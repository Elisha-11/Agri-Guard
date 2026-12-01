"""The agrovet inbox: who can see what, and replying."""

import uuid

import pytest
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from apps.agrovets.models import Agrovet, AgrovetMessage, AgrovetReply, AgrovetRequest
from apps.core.tests.contract import assert_matches_contract
from apps.core.tests.factories import FarmerFactory
from apps.diagnoses.tests.test_photo_api import PHOTO

URL = "/api/v1/agrovet-inbox/"


def client_for(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(user).access_token}")
    return client


def shop(name, **extra):
    fields = {"town": "Choma", "district": "Choma", "province": "Southern", "is_approved": True}
    return Agrovet.objects.create(name=name, **{**fields, **extra})


@pytest.fixture
def agrovet(db):
    return shop("Test Agrovet")


@pytest.fixture
def staff(agrovet):
    user = FarmerFactory(phone="+260951234567")
    agrovet.staff.add(user)
    return user


@pytest.fixture
def staff_api(staff):
    return client_for(staff)


@pytest.fixture
def item(agrovet, farmer):
    return AgrovetRequest.objects.create(
        client_id=uuid.uuid4(), farmer=farmer, agrovet=agrovet, crop="maize", description="Stripes"
    )


def reply(api, item, **extra):
    data = {"client_id": str(uuid.uuid4()), "text": "Yes, we have it", **extra}
    return api.post(f"{URL}{item.client_id}/replies/", data, format="json")


class TestAccess:
    def test_me_says_who_is_staff(self, staff_api, farmer_api):
        mine = staff_api.get("/api/v1/me/").json()
        assert mine["is_agrovet_staff"] is True
        assert_matches_contract(mine, "Farmer")
        assert farmer_api.get("/api/v1/me/").json()["is_agrovet_staff"] is False

    def test_staff_cannot_be_self_assigned(self, farmer_api):
        farmer_api.patch("/api/v1/me/", {"is_agrovet_staff": True}, format="json")
        assert farmer_api.get("/api/v1/me/").json()["is_agrovet_staff"] is False

    def test_farmers_and_strangers(self, farmer_api, item):
        response = farmer_api.get(URL)
        assert response.status_code == 403
        assert response.json()["code"] == "not_agrovet_staff"
        assert APIClient().get(URL).status_code == 401

    def test_another_shops_staff_see_nothing(self, item):
        other = FarmerFactory(phone="+260961234567")
        shop("Other").staff.add(other)
        api = client_for(other)
        assert api.get(URL).json() == []
        assert reply(api, item).status_code == 404
        assert api.post(f"{URL}{item.client_id}/seen/").status_code == 404
        assert api.get(f"{URL}{item.client_id}/photo/").status_code == 404
        assert AgrovetReply.objects.count() == 0

    @pytest.mark.parametrize("change", ["suspend", "remove"])
    def test_losing_access_is_immediate(self, staff_api, agrovet, staff, item, change):
        assert staff_api.get(URL).status_code == 200
        if change == "suspend":
            agrovet.is_approved = False
            agrovet.save()
        else:
            agrovet.staff.remove(staff)
        assert staff_api.get(URL).status_code == 403
        assert reply(staff_api, item).status_code == 404


class TestInbox:
    def test_open_requests_oldest_first(self, staff_api, agrovet, farmer, item):
        newer = AgrovetRequest.objects.create(
            client_id=uuid.uuid4(), farmer=farmer, agrovet=agrovet, crop="maize"
        )
        AgrovetRequest.objects.create(
            client_id=uuid.uuid4(), farmer=farmer, agrovet=agrovet, crop="maize", status="closed"
        )
        AgrovetMessage.objects.create(request=item, sender="farmer", text="Hello?")
        data = staff_api.get(URL).json()
        assert_matches_contract(data, "InboxItem", many=True)
        assert [row["client_id"] for row in data] == [str(item.client_id), str(newer.client_id)]
        assert data[0]["messages"][0]["text"] == "Hello?"

    def test_phone_only_when_shared(self, staff_api, farmer, item):
        response = staff_api.get(URL)
        assert response.json()[0]["farmer_phone"] is None
        assert farmer.phone not in response.content.decode()
        item.share_phone = True
        item.save()
        assert staff_api.get(URL).json()[0]["farmer_phone"] == farmer.phone

    def test_queries_do_not_grow(self, staff_api, agrovet, farmer, django_assert_max_num_queries):
        for _ in range(8):
            row = AgrovetRequest.objects.create(
                client_id=uuid.uuid4(), farmer=farmer, agrovet=agrovet, crop="maize"
            )
            AgrovetMessage.objects.create(request=row, text="Hi")
        with django_assert_max_num_queries(8):
            staff_api.get(URL)

    def test_seen(self, staff_api, item):
        for _ in range(2):
            assert staff_api.post(f"{URL}{item.client_id}/seen/").status_code == 204
        item.refresh_from_db()
        assert item.status == "seen"

    def test_photo(self, staff_api, farmer_api, item, settings, tmp_path):
        settings.MEDIA_ROOT = tmp_path
        url = f"{URL}{item.client_id}/photo/"
        assert staff_api.get(url).status_code == 404
        farmer_api.put(f"/api/v1/agrovet-requests/{item.client_id}/photo/", PHOTO, content_type="image/jpeg")
        response = staff_api.get(url)
        assert response["Content-Type"] == "image/jpeg"
        assert b"".join(response.streaming_content) == PHOTO
        assert farmer_api.get(url).status_code == 404
        farmer_api.post(f"/api/v1/agrovet-requests/{item.client_id}/close/")
        assert staff_api.get(url).status_code == 404


class TestReply:
    def test_reaches_the_farmer_once(self, staff, staff_api, farmer_api, item):
        data = {
            "client_id": str(uuid.uuid4()),
            "in_stock": True,
            "price_amount": 150,
            "product_name": "Seed",
            "visit_farm": True,
            "text": "Come any day",
        }
        url = f"{URL}{item.client_id}/replies/"
        first = staff_api.post(url, data, format="json")
        assert first.status_code == 201
        assert_matches_contract(first.json(), "AgrovetReply")
        assert staff_api.post(url, data, format="json").status_code == 200

        row = farmer_api.get("/api/v1/agrovet-requests/").json()[0]
        assert row["status"] == "replied"
        assert len(row["replies"]) == 1
        assert row["replies"][0]["price"]["amount"] == 150
        assert AgrovetReply.objects.get().replied_by == staff
        assert staff.phone not in str(row)

    @pytest.mark.parametrize(
        "extra", [{"text": ""}, {"text": "  "}, {"price_amount": -1}, {"text": "x" * 1001}]
    )
    def test_bad_reply(self, staff_api, item, extra):
        assert reply(staff_api, item, **extra).status_code == 400

    def test_out_of_stock_alone_is_enough(self, staff_api, item):
        assert reply(staff_api, item, text="", in_stock=False).status_code == 201

    def test_closed(self, staff_api, farmer_api, item):
        farmer_api.post(f"/api/v1/agrovet-requests/{item.client_id}/close/")
        response = reply(staff_api, item)
        assert response.status_code == 409
        assert response.json()["code"] == "request_closed"

    def test_id_used_on_another_request(self, staff_api, agrovet, farmer, item):
        other = AgrovetRequest.objects.create(
            client_id=uuid.uuid4(), farmer=farmer, agrovet=agrovet, crop="maize"
        )
        used = str(uuid.uuid4())
        reply(staff_api, item, client_id=used)
        assert reply(staff_api, other, client_id=used).json()["code"] == "conflict"
