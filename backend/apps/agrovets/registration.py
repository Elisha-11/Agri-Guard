"""Shops register in the app and sign in once an admin has approved them (ADR 0022, contract 0.8.0).

The sign-in credential is the phone number, proved by SMS code both when registering and at each sign-in.
Registering creates no account and no session. A number can also belong to a farmer: whatever happens to the
registration, their farmer sign-in is untouched.
"""

from django.db import IntegrityError, transaction
from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework import exceptions, serializers, status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts import otp
from apps.accounts.models import Farmer
from apps.accounts.serializers import OtpVerifySerializer, TokenPairSerializer
from apps.accounts.views import InvalidCode
from apps.core.serializers import ErrorSerializer
from apps.core.validators import validate_zambian_phone
from apps.farms.views import ClientIdConflict

from .models import AgrovetRegistration, RegistrationStatus


class AlreadyRegistered(exceptions.APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "This phone number already has a shop, or one waiting for review."
    default_code = "already_registered"


class ShopSignInRefused(exceptions.PermissionDenied):
    """403 with the reason as `code`. Only ever sent to someone who has just proved the number is theirs."""

    MESSAGES = {
        "not_registered": "No shop is registered with this number.",
        "registration_pending": "Your registration is waiting for review.",
        "registration_rejected": "Your registration was not approved.",
        "shop_suspended": "This shop is suspended.",
    }

    def __init__(self, code, reason=""):
        super().__init__(reason or self.MESSAGES[code], code)


class RegistrationSerializer(serializers.Serializer):
    """Contract `AgrovetRegistrationCreate`."""

    client_id = serializers.UUIDField()
    phone = serializers.CharField(max_length=13, validators=[validate_zambian_phone])
    code = serializers.RegexField(r"^\d{6}$", error_messages={"invalid": "The code is 6 digits."})
    contact_name = serializers.CharField(max_length=80)
    name = serializers.CharField(max_length=80)
    town = serializers.CharField(max_length=60)
    district = serializers.CharField(max_length=60)
    province = serializers.CharField(max_length=40)
    shop_phone = serializers.CharField(
        max_length=13, required=False, allow_blank=True, default="", validators=[validate_zambian_phone]
    )
    whatsapp = serializers.CharField(
        max_length=13, required=False, allow_blank=True, default="", validators=[validate_zambian_phone]
    )


class RegistrationResultSerializer(serializers.Serializer):
    """Contract `AgrovetRegistration`."""

    client_id = serializers.UUIDField()
    status = serializers.ChoiceField(choices=RegistrationStatus.choices)


def prove_phone(phone, code):
    """Use up the SMS code, or raise the same errors as farmer sign-in."""
    try:
        otp.consume_code(phone, code)
    except otp.OtpInvalid as exc:
        raise InvalidCode() from exc
    except otp.OtpRateLimited as exc:
        raise exceptions.Throttled(
            wait=exc.wait, detail="Too many wrong codes. Please request a new code."
        ) from exc


class PublicView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []


class RegistrationView(PublicView):
    @extend_schema(
        tags=["agrovets"],
        operation_id="registerAgrovet",
        summary="Register a shop for review (idempotent on client_id); never signs anyone in",
        request=RegistrationSerializer,
        responses={
            201: RegistrationResultSerializer,
            200: OpenApiResponse(RegistrationResultSerializer, description="Already stored (same client_id)"),
            400: ErrorSerializer,
            401: ErrorSerializer,
            409: ErrorSerializer,
            429: ErrorSerializer,
        },
    )
    def post(self, request):
        body = RegistrationSerializer(data=request.data)
        body.is_valid(raise_exception=True)  # before the code is used up
        data = dict(body.validated_data)
        code = data.pop("code")

        # A resend after a lost answer: its code is already used, so it must not be checked again.
        existing = self._existing(data)
        if existing:
            return Response(RegistrationResultSerializer(existing).data)

        prove_phone(data["phone"], code)
        # Only after the code, so nobody else can learn which numbers have a shop.
        owner = Farmer.objects.filter(phone=data["phone"]).first()
        if owner and owner.staffed_agrovets.exists():
            raise AlreadyRegistered()
        try:
            with transaction.atomic():
                registration = AgrovetRegistration.objects.create(**data)
        except IntegrityError as exc:
            existing = self._existing(data)  # a parallel copy won the race
            if existing:
                return Response(RegistrationResultSerializer(existing).data)
            raise AlreadyRegistered() from exc  # one waiting for review per number
        return Response(RegistrationResultSerializer(registration).data, status=status.HTTP_201_CREATED)

    @staticmethod
    def _existing(data):
        found = AgrovetRegistration.objects.filter(client_id=data["client_id"]).first()
        if found and found.phone != data["phone"]:
            raise ClientIdConflict()
        return found


class ShopVerifyView(PublicView):
    @extend_schema(
        tags=["agrovets"],
        operation_id="verifyAgrovetOtp",
        summary="Shop sign-in: exchange phone + code for tokens, once approved",
        request=OtpVerifySerializer,
        responses={
            200: TokenPairSerializer,
            400: ErrorSerializer,
            401: ErrorSerializer,
            403: OpenApiResponse(ErrorSerializer, description="Not approved; `code` says why"),
            429: ErrorSerializer,
        },
    )
    def post(self, request):
        body = OtpVerifySerializer(data=request.data)
        body.is_valid(raise_exception=True)
        phone = body.validated_data["phone"]
        prove_phone(phone, body.validated_data["code"])

        account = Farmer.objects.filter(phone=phone, is_active=True).first()
        if account and account.staffed_agrovets.filter(is_approved=True).exists():
            refresh = RefreshToken.for_user(account)
            return Response(
                {"access": str(refresh.access_token), "refresh": str(refresh), "is_new_user": False}
            )
        if account and account.staffed_agrovets.exists():
            raise ShopSignInRefused("shop_suspended")
        latest = AgrovetRegistration.objects.filter(phone=phone).order_by("-created_at").first()
        if latest and latest.status == RegistrationStatus.PENDING:
            raise ShopSignInRefused("registration_pending")
        if latest and latest.status == RegistrationStatus.REJECTED:
            raise ShopSignInRefused("registration_rejected", latest.rejection_reason)
        raise ShopSignInRefused("not_registered")
