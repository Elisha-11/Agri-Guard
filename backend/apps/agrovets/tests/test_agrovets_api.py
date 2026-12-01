"""Agrovet directory, requests, replies, messages and photos."""

import uuid
from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.agrovets.models import Agrovet, AgrovetMessage, AgrovetReply, AgrovetRequest
from apps.core.tests.contract import assert_matches_contract
from apps.core.tests.factories import FarmerFactory
from apps.diagnoses.tests.test_photo_api import PHOTO

URL = "/api/v1/agrovet-requests/"


@pytest.fixture
def agrovet(db):
    return Agrovet.objects.create(
        name="Test Agrovet",
        town="Choma",
        district="Choma",
        province="Southern",
        latitude="-16.800",
        longitude="26.980",
        is_approved=True,
    )


@pytest.fixture
def other_api(db):
    from rest_framework_simplejwt.tokens import RefreshToken

    client = APIClient()
    token = RefreshToken.for_user(FarmerFactory(phone="+260961234567")).access_token
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return client


def body(agrovet, **extra):
    return {"client_id": str(uuid.uuid4()), "agrovet_id": str(agrovet.id), "crop": "maize", **extra}


def ask(api, agrovet, **extra):
    data = body(agrovet, **extra)
    return data["client_id"], api.post(URL, data, format="json")


class TestDirectory:
    def test_public_approved_only_with_etag(self, agrovet):
        Agrovet.objects.create(name="Hidden", town="X", district="X", province="X")
        response = APIClient().get("/api/v1/agrovets/")
        assert response.status_code == 200
        assert [item["name"] for item in response.json()] == ["Test Agrovet"]
        assert_matches_contract(response.json(), "Agrovet", many=True)
        again = APIClient().get("/api/v1/agrovets/", HTTP_IF_NONE_MATCH=response["ETag"])
        assert again.status_code == 304

    def test_etag_changes_when_an_agrovet_is_suspended(self, agrovet):
        first = APIClient().get("/api/v1/agrovets/")["ETag"]
        agrovet.is_approved = False
        agrovet.save()
        assert APIClient().get("/api/v1/agrovets/")["ETag"] != first


class TestCreate:
    def test_created_then_repeated(self, farmer_api, agrovet, taxonomy):
        data = body(
            agrovet,
            description="Yellow stripes",
            class_id="maize__streak_virus",
            prediction_status="confident",
            district="Choma",
        )
        first = farmer_api.post(URL, data, format="json")
        assert first.status_code == 201
        assert_matches_contract(first.json(), "AgrovetRequest")
        assert first.json()["created_at"].endswith("Z")
        assert farmer_api.post(URL, data, format="json").status_code == 200
        assert AgrovetRequest.objects.count() == 1

    def test_optional_fields_left_out(self, farmer_api, agrovet):
        _, response = ask(farmer_api, agrovet)
        assert response.status_code == 201
        assert response.json()["class_id"] is None
        assert response.json()["share_phone"] is False

    def test_rejected_photo_status_is_allowed(self, farmer_api, agrovet):
        assert ask(farmer_api, agrovet, prediction_status="rejected")[1].status_code == 201

    def test_unknown_class(self, farmer_api, agrovet, taxonomy):
        _, response = ask(farmer_api, agrovet, class_id="maize__nope")
        assert response.status_code == 400
        assert "class_id" in response.json()["fields"]

    def test_suspended_agrovet_refuses_new_but_not_a_resend(self, farmer_api, agrovet):
        sent = body(agrovet)
        farmer_api.post(URL, sent, format="json")
        agrovet.is_approved = False
        agrovet.save()
        assert farmer_api.post(URL, sent, format="json").status_code == 200
        _, response = ask(farmer_api, agrovet)
        assert response.status_code == 400
        assert response.json()["code"] == "agrovet_unavailable"

    def test_client_id_of_another_account(self, farmer_api, other_api, agrovet):
        data = body(agrovet)
        farmer_api.post(URL, data, format="json")
        assert other_api.post(URL, data, format="json").status_code == 409

    def test_needs_sign_in(self, agrovet):
        assert APIClient().post(URL, body(agrovet), format="json").status_code == 401

    def test_limit_per_farmer(self, farmer_api, other_api, agrovet, settings):
        settings.AGROVET_REQUESTS_PER_FARMER_PER_DAY = 2
        ask(farmer_api, agrovet)
        ask(farmer_api, agrovet)
        _, response = ask(farmer_api, agrovet)
        assert response.status_code == 429
        assert 0 < int(response["Retry-After"]) <= 86400
        assert ask(other_api, agrovet)[1].status_code == 201
        AgrovetRequest.objects.update(created_at=timezone.now() - timedelta(days=2))
        assert ask(farmer_api, agrovet)[1].status_code == 201

    def test_limit_per_agrovet(self, farmer_api, other_api, agrovet, settings):
        settings.AGROVET_REQUESTS_PER_AGROVET_PER_DAY = 1
        ask(farmer_api, agrovet)
        assert ask(other_api, agrovet)[1].status_code == 429


class TestListAndClose:
    def test_only_own_and_since(self, farmer_api, other_api, agrovet):
        client_id, created = ask(farmer_api, agrovet)
        assert other_api.get(URL).json() == []
        since = created.json()["updated_at"]
        assert farmer_api.get(URL, {"since": since}).json() == []

        AgrovetReply.objects.create(
            request=AgrovetRequest.objects.get(client_id=client_id),
            in_stock=True,
            price_amount="150.00",
            product_name="Seed",
            text="Yes",
        )
        changed = farmer_api.get(URL, {"since": since}).json()
        assert_matches_contract(changed, "AgrovetRequest", many=True)
        assert changed[0]["status"] == "replied"
        reply = changed[0]["replies"][0]
        assert reply["price"] == {"amount": 150.0, "currency": "ZMW"}
        assert reply["product"] == {"id": None, "name": "Seed"}

    def test_bad_since(self, farmer_api):
        assert farmer_api.get(URL, {"since": "yesterday"}).status_code == 400

    def test_close_twice_and_a_late_reply_keeps_it_closed(self, farmer_api, agrovet):
        client_id, _ = ask(farmer_api, agrovet)
        item = AgrovetRequest.objects.get(client_id=client_id)  # loaded before the close, as the admin would
        assert farmer_api.post(f"{URL}{client_id}/close/").json()["status"] == "closed"
        assert farmer_api.post(f"{URL}{client_id}/close/").status_code == 200
        AgrovetReply.objects.create(request=item, text="Late")
        item.refresh_from_db()
        assert item.status == "closed"

    def test_another_farmers_request_is_not_found(self, farmer_api, other_api, agrovet):
        client_id, _ = ask(farmer_api, agrovet)
        assert other_api.post(f"{URL}{client_id}/close/").status_code == 404
        assert other_api.get(f"{URL}{client_id}/messages/").status_code == 404
        assert other_api.put(f"{URL}{client_id}/photo/", PHOTO, content_type="image/jpeg").status_code == 404


class TestMessages:
    def test_send_repeat_and_fetch(self, farmer_api, agrovet):
        client_id, _ = ask(farmer_api, agrovet)
        url = f"{URL}{client_id}/messages/"
        message = {"client_id": str(uuid.uuid4()), "text": "Hello"}
        first = farmer_api.post(url, message, format="json")
        assert first.status_code == 201
        assert_matches_contract(first.json(), "AgrovetMessage")
        assert farmer_api.post(url, message, format="json").status_code == 200

        item = AgrovetRequest.objects.get(client_id=client_id)
        AgrovetMessage.objects.create(request=item, text="Good morning")
        later = farmer_api.get(url, {"since": first.json()["created_at"]}).json()
        assert [(m["sender"], m["text"]) for m in later] == [("agrovet", "Good morning")]
        assert farmer_api.get(URL).json()[0]["last_message_at"] == later[0]["created_at"]

    @pytest.mark.parametrize("text", ["", "   ", "x" * 1001])
    def test_bad_text(self, farmer_api, agrovet, text):
        client_id, _ = ask(farmer_api, agrovet)
        message = {"client_id": str(uuid.uuid4()), "text": text}
        response = farmer_api.post(f"{URL}{client_id}/messages/", message, format="json")
        assert response.status_code == 400

    def test_closed_request(self, farmer_api, agrovet):
        client_id, _ = ask(farmer_api, agrovet)
        farmer_api.post(f"{URL}{client_id}/close/")
        message = {"client_id": str(uuid.uuid4()), "text": "Hello"}
        response = farmer_api.post(f"{URL}{client_id}/messages/", message, format="json")
        assert response.status_code == 409
        assert response.json()["code"] == "request_closed"


class TestPhoto:
    def test_needs_no_training_consent_and_replaces(self, farmer, farmer_api, agrovet, settings, tmp_path):
        settings.MEDIA_ROOT = tmp_path
        assert farmer.photo_consent is False
        client_id, _ = ask(farmer_api, agrovet)
        url = f"{URL}{client_id}/photo/"
        assert farmer_api.put(url, b"not a jpeg", content_type="image/jpeg").status_code == 400
        assert farmer_api.put(url, PHOTO, content_type="image/jpeg").status_code == 204
        assert farmer_api.put(url, PHOTO, content_type="image/jpeg").status_code == 204
        assert len(list(tmp_path.rglob("*.jpg"))) == 1
        assert farmer_api.get(URL).json()[0]["has_photo"] is True


class TestAdminPrivacy:
    def test_phone_only_shown_when_shared(self, client, farmer, farmer_api, agrovet):
        client.force_login(FarmerFactory(phone="+260951234567", is_staff=True, is_superuser=True))
        client_id, _ = ask(farmer_api, agrovet)
        item = AgrovetRequest.objects.get(client_id=client_id)
        pages = ["/admin/agrovets/agrovetrequest/", f"/admin/agrovets/agrovetrequest/{item.pk}/change/"]
        for page in pages:
            response = client.get(page)
            assert response.status_code == 200
            assert farmer.phone not in response.content.decode()
        item.share_phone = True
        item.save()
        assert farmer.phone in client.get(pages[1]).content.decode()
