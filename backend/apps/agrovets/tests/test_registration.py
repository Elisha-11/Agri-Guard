"""Shop registration, review in the admin, and shop sign-in."""

import re
import uuid

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import Farmer
from apps.agrovets.models import Agrovet, AgrovetRegistration
from apps.core.tests.contract import assert_matches_contract
from apps.core.tests.factories import FarmerFactory

PHONE = "+260951234567"
REGISTER = "/api/v1/agrovet-registrations/"
SIGN_IN = "/api/v1/agrovet-auth/verify/"

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def no_code_limit(settings):
    settings.OTP_MAX_REQUESTS = 50


@pytest.fixture
def get_code(sms_outbox):
    def get(phone=PHONE):
        response = APIClient().post("/api/v1/auth/otp/request/", {"phone": phone}, format="json")
        assert response.status_code == 202
        return re.search(r"\b\d{6}\b", str(sms_outbox[-1])).group()

    return get


@pytest.fixture
def admin(client):
    client.force_login(FarmerFactory(phone="+260970000001", is_staff=True, is_superuser=True))
    return client


def details(code, **extra):
    return {
        "client_id": str(uuid.uuid4()),
        "phone": PHONE,
        "code": code,
        "contact_name": "Test Person",
        "name": "New Shop",
        "town": "Choma",
        "district": "Choma",
        "province": "Southern",
        **extra,
    }


def register(get_code, **extra):
    response = APIClient().post(REGISTER, details(get_code(), **extra), format="json")
    assert response.status_code == 201, response.content
    return AgrovetRegistration.objects.get(client_id=response.json()["client_id"])


def sign_in(get_code, phone=PHONE):
    return APIClient().post(SIGN_IN, {"phone": phone, "code": get_code(phone)}, format="json")


def review(admin, registration, status, reason=""):
    page = reverse("admin:agrovets_agrovetregistration_change", args=[registration.pk])
    return admin.post(page, {"status": status, "rejection_reason": reason})


class TestRegister:
    def test_waits_and_creates_no_account_shop_or_session(self, get_code):
        response = APIClient().post(REGISTER, details(get_code(), whatsapp="+260971111111"), format="json")
        assert response.status_code == 201
        assert_matches_contract(response.json(), "AgrovetRegistration")
        assert response.json()["status"] == "pending"
        assert not Farmer.objects.exists()
        assert not Agrovet.objects.exists()
        assert APIClient().get("/api/v1/agrovets/").json() == []

    def test_resend_with_the_used_code(self, get_code):
        data = details(get_code())
        assert APIClient().post(REGISTER, data, format="json").status_code == 201
        assert APIClient().post(REGISTER, data, format="json").status_code == 200
        assert AgrovetRegistration.objects.count() == 1

    def test_someone_elses_client_id(self, get_code):
        first = register(get_code)
        data = details("123456", client_id=str(first.client_id), phone="+260961234567")
        assert APIClient().post(REGISTER, data, format="json").status_code == 409

    def test_wrong_code(self, get_code):
        wrong = "000000" if get_code() != "000000" else "111111"
        assert APIClient().post(REGISTER, details(wrong), format="json").status_code == 401
        assert not AgrovetRegistration.objects.exists()

    def test_a_mistake_in_the_form_does_not_use_up_the_code(self, get_code):
        data = details(get_code())
        assert APIClient().post(REGISTER, {**data, "name": ""}, format="json").status_code == 400
        assert APIClient().post(REGISTER, {**data, "whatsapp": "12"}, format="json").status_code == 400
        assert APIClient().post(REGISTER, data, format="json").status_code == 201

    def test_one_waiting_per_number(self, get_code):
        register(get_code)
        response = APIClient().post(REGISTER, details(get_code()), format="json")
        assert response.status_code == 409
        assert response.json()["code"] == "already_registered"

    def test_status_and_review_fields_cannot_be_sent(self, get_code):
        registration = register(get_code, status="approved", agrovet=str(uuid.uuid4()))
        assert registration.status == "pending"

    def test_blocked_account_cannot_register(self, get_code):
        FarmerFactory(phone=PHONE)
        code = get_code()
        Farmer.objects.filter(phone=PHONE).update(is_active=False)
        assert APIClient().post(REGISTER, details(code), format="json").status_code == 401


class TestSignIn:
    def test_refused_while_waiting(self, get_code):
        register(get_code)
        response = sign_in(get_code)
        assert response.status_code == 403
        assert response.json()["code"] == "registration_pending"
        assert "access" not in response.json()
        assert not Farmer.objects.exists()

    def test_allowed_after_approval(self, get_code, admin):
        registration = register(get_code, shop_phone="+260971111111")
        assert review(admin, registration, "approved").status_code == 302
        response = sign_in(get_code)
        assert response.status_code == 200
        assert_matches_contract(response.json(), "TokenPair")
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {response.json()['access']}")
        assert api.get("/api/v1/agrovet-inbox/").status_code == 200
        assert api.get("/api/v1/me/").json()["is_agrovet_staff"] is True
        listed = APIClient().get("/api/v1/agrovets/").json()
        assert [(shop["name"], shop["phone"]) for shop in listed] == [("New Shop", "+260971111111")]

    def test_rejected_with_the_reason_then_may_register_again(self, get_code, admin):
        registration = register(get_code)
        review(admin, registration, "rejected", "We could not reach the shop.")
        response = sign_in(get_code)
        assert response.status_code == 403
        assert response.json() == {
            "code": "registration_rejected",
            "message": "We could not reach the shop.",
        }
        assert not Agrovet.objects.exists()
        register(get_code)
        assert sign_in(get_code).json()["code"] == "registration_pending"

    def test_suspended_and_unknown(self, get_code, admin):
        assert sign_in(get_code).json()["code"] == "not_registered"
        review(admin, register(get_code), "approved")
        Agrovet.objects.update(is_approved=False)
        assert sign_in(get_code).json()["code"] == "shop_suspended"

    def test_status_needs_the_code(self, get_code):
        register(get_code)
        response = APIClient().post(SIGN_IN, {"phone": PHONE, "code": "000000"}, format="json")
        assert response.status_code == 401

    def test_wrong_guesses_lock_the_code(self, get_code, settings):
        code = get_code()
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(settings.OTP_MAX_ATTEMPTS):
            APIClient().post(SIGN_IN, {"phone": PHONE, "code": wrong}, format="json")
        assert APIClient().post(SIGN_IN, {"phone": PHONE, "code": code}, format="json").status_code == 429


class TestFarmerSideIsSeparate:
    @pytest.mark.parametrize("decision", [None, "rejected"])
    def test_farmer_sign_in_still_works(self, get_code, admin, decision):
        farmer = FarmerFactory(phone=PHONE)
        registration = register(get_code)
        if decision:
            review(admin, registration, decision, "No")
        response = APIClient().post(
            "/api/v1/auth/otp/verify/", {"phone": PHONE, "code": get_code()}, format="json"
        )
        assert response.status_code == 200
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {response.json()['access']}")
        assert api.get("/api/v1/me/").json()["id"] == str(farmer.id)
        assert api.get("/api/v1/agrovet-inbox/").status_code == 403

    def test_approval_uses_the_existing_account(self, get_code, admin):
        farmer = FarmerFactory(phone=PHONE, photo_consent=True)
        review(admin, register(get_code), "approved")
        assert list(Agrovet.objects.get().staff.all()) == [farmer]
        farmer.refresh_from_db()
        assert farmer.photo_consent is True


class TestReview:
    def test_pages_load_and_record_the_reviewer(self, get_code, admin):
        registration = register(get_code)
        assert admin.get(reverse("admin:agrovets_agrovetregistration_changelist")).status_code == 200
        page = reverse("admin:agrovets_agrovetregistration_change", args=[registration.pk])
        assert "New Shop" in admin.get(page).content.decode()
        review(admin, registration, "approved")
        registration.refresh_from_db()
        assert registration.reviewed_by.phone == "+260970000001"
        assert registration.reviewed_at is not None
        assert registration.agrovet.name == "New Shop"

    def test_rejecting_needs_a_reason(self, get_code, admin):
        registration = register(get_code)
        assert review(admin, registration, "rejected").status_code == 200  # the form again, with an error
        registration.refresh_from_db()
        assert registration.status == "pending"

    def test_a_decision_is_final(self, get_code, admin):
        registration = register(get_code)
        review(admin, registration, "approved")
        review(admin, registration, "rejected", "Changed my mind")
        registration.refresh_from_db()
        assert registration.status == "approved"
        assert Agrovet.objects.count() == 1

    def test_approving_twice_makes_one_shop(self, get_code):
        registration = register(get_code)
        stale = AgrovetRegistration.objects.get(pk=registration.pk)
        assert registration.approve(None) is True
        assert stale.approve(None) is False
        assert Agrovet.objects.count() == 1

    def test_cannot_be_added_by_hand(self, admin):
        assert admin.get(reverse("admin:agrovets_agrovetregistration_add")).status_code == 403
