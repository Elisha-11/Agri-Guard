"""Agrovet directory and requests (ADR 0020, contract 0.6.0).

Creation is idempotent on `client_id`: 201 new, 200 already sent by this account, 409 used by another account.
"""

import hashlib
import json
from datetime import timedelta

from django.conf import settings
from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema
from rest_framework import exceptions, serializers, status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.catalog.models import Disease
from apps.catalog.views import etag_matches
from apps.core.serializers import ErrorSerializer
from apps.diagnoses.models import Diagnosis
from apps.diagnoses.photos import InvalidPhoto, JpegParser, strip_metadata
from apps.farms.views import ClientIdConflict

from .models import Agrovet, AgrovetMessage, AgrovetRequest, RequestStatus, Sender
from .serializers import (
    AgrovetMessageCreateSerializer,
    AgrovetMessageSerializer,
    AgrovetRequestCreateSerializer,
    AgrovetRequestSerializer,
    AgrovetSerializer,
)

ONE_DAY = timedelta(days=1)


class AgrovetUnavailable(exceptions.APIException):
    status_code = status.HTTP_400_BAD_REQUEST
    default_detail = "This agrovet is not taking requests any more. Please choose another one."
    default_code = "agrovet_unavailable"


class RequestClosed(exceptions.APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "This request is closed."
    default_code = "request_closed"


class SinceSerializer(serializers.Serializer):
    since = serializers.DateTimeField(required=False)


SINCE = OpenApiParameter("since", OpenApiTypes.DATETIME, description="Only what changed after this.")


def since_of(request):
    query = SinceSerializer(data=request.query_params)
    query.is_valid(raise_exception=True)
    return query.validated_data.get("since")


def own_request(request, client_id, *, lock=False):
    """The farmer's own request; anyone else's reads as not found."""
    requests = AgrovetRequest.objects.select_for_update() if lock else AgrovetRequest.objects
    found = requests.filter(farmer=request.user, client_id=client_id).first()
    if found is None:
        raise exceptions.NotFound("No request with this client_id.")
    return found


class AgrovetListView(APIView):
    """Public, like the advisory bundle: the directory is there before sign-in and offline."""

    permission_classes = [AllowAny]
    authentication_classes = []

    @extend_schema(
        tags=["agrovets"],
        operation_id="listAgrovets",
        summary="Approved agrovets, cached on the phone with an ETag",
        parameters=[OpenApiParameter("If-None-Match", OpenApiTypes.STR, OpenApiParameter.HEADER)],
        responses={
            200: AgrovetSerializer(many=True),
            304: OpenApiResponse(description="Cached directory is current"),
        },
    )
    def get(self, request):
        data = AgrovetSerializer(Agrovet.objects.filter(is_approved=True), many=True).data
        digest = hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()
        etag = f'"{digest[:32]}"'
        headers = {"ETag": etag, "Cache-Control": "no-cache"}
        if etag_matches(request.headers.get("If-None-Match"), etag):
            return Response(status=status.HTTP_304_NOT_MODIFIED, headers=headers)
        return Response(data, headers=headers)


class AgrovetRequestListView(APIView):
    @extend_schema(
        tags=["agrovets"],
        operation_id="listAgrovetRequests",
        summary="The farmer's own requests, with replies",
        parameters=[SINCE],
        responses={200: AgrovetRequestSerializer(many=True), 400: ErrorSerializer, 401: ErrorSerializer},
    )
    def get(self, request):
        since = since_of(request)
        requests = AgrovetRequest.objects.filter(farmer=request.user).prefetch_related("replies")
        if since:
            requests = requests.filter(updated_at__gt=since)
        return Response(AgrovetRequestSerializer(requests, many=True).data)

    @extend_schema(
        tags=["agrovets"],
        operation_id="createAgrovetRequest",
        summary="Ask an agrovet (idempotent on client_id)",
        request=AgrovetRequestCreateSerializer,
        responses={
            201: AgrovetRequestSerializer,
            200: OpenApiResponse(AgrovetRequestSerializer, description="Already stored (same client_id)"),
            400: ErrorSerializer,
            401: ErrorSerializer,
            409: ErrorSerializer,
            429: ErrorSerializer,
        },
    )
    def post(self, request):
        body = AgrovetRequestCreateSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data

        # Before any other rule: a resend must succeed even if the agrovet was suspended meanwhile.
        existing = self._existing(data["client_id"], request.user)
        if existing:
            return Response(AgrovetRequestSerializer(existing).data)

        agrovet = Agrovet.objects.filter(pk=data["agrovet_id"], is_approved=True).first()
        if agrovet is None:
            raise AgrovetUnavailable()

        class_id = data.get("class_id")
        disease = Disease.objects.filter(class_id=class_id).first() if class_id else None
        if class_id and disease is None:
            raise serializers.ValidationError({"class_id": [f"Unknown class {class_id!r}."]})

        # Optional link: a diagnosis that has not synced yet is simply left out.
        diagnosis = None
        if data.get("diagnosis_client_id"):
            diagnosis = Diagnosis.objects.filter(
                farmer=request.user, client_id=data["diagnosis_client_id"]
            ).first()

        self._check_limits(request.user, agrovet)
        created = AgrovetRequest(
            client_id=data["client_id"],
            farmer=request.user,
            agrovet=agrovet,
            crop=data["crop"],
            description=data["description"].strip(),
            disease=disease,
            prediction_status=data.get("prediction_status", ""),
            district=data.get("district", ""),
            share_phone=data["share_phone"],
            diagnosis=diagnosis,
        )
        try:
            with transaction.atomic():
                created.save()
        except IntegrityError:
            existing = self._existing(data["client_id"], request.user)  # a parallel copy won the race
            if existing:
                return Response(AgrovetRequestSerializer(existing).data)
            raise
        return Response(AgrovetRequestSerializer(created).data, status=status.HTTP_201_CREATED)

    @staticmethod
    def _existing(client_id, user):
        found = AgrovetRequest.objects.filter(client_id=client_id).first()
        if found and found.farmer_id != user.pk:
            raise ClientIdConflict()
        return found

    @staticmethod
    def _check_limits(farmer, agrovet):
        now = timezone.now()
        recent = AgrovetRequest.objects.filter(created_at__gt=now - ONE_DAY)
        for requests, limit in (
            (recent.filter(farmer=farmer), settings.AGROVET_REQUESTS_PER_FARMER_PER_DAY),
            (recent.filter(agrovet=agrovet), settings.AGROVET_REQUESTS_PER_AGROVET_PER_DAY),
        ):
            times = list(requests.order_by("created_at").values_list("created_at", flat=True))
            if len(times) >= limit:
                frees_at = (times[len(times) - limit] if limit else now) + ONE_DAY
                raise exceptions.Throttled(
                    wait=max((frees_at - now).total_seconds(), 1),
                    detail="Too many requests today. This one will be sent later.",
                )


class AgrovetRequestCloseView(APIView):
    @extend_schema(
        tags=["agrovets"],
        operation_id="closeAgrovetRequest",
        summary="Close a request (closing twice is a success)",
        request=None,
        responses={200: AgrovetRequestSerializer, 401: ErrorSerializer, 404: ErrorSerializer},
    )
    @transaction.atomic
    def post(self, request, client_id):
        found = own_request(request, client_id, lock=True)
        if found.status != RequestStatus.CLOSED:
            found.touch(status=RequestStatus.CLOSED)
        return Response(AgrovetRequestSerializer(found).data)


class AgrovetRequestPhotoView(APIView):
    """Separate from the diagnosis photo: the farmer chose to show this photo to this agrovet. That is not
    consent to use it for training, so `photo_consent` is neither needed nor implied.
    """

    parser_classes = [JpegParser]

    @extend_schema(
        tags=["agrovets"],
        operation_id="uploadAgrovetRequestPhoto",
        summary="Attach a photo to a request (JPEG, max 1 MB)",
        request={"image/jpeg": OpenApiTypes.BINARY},
        responses={
            204: OpenApiResponse(description="Stored"),
            400: ErrorSerializer,
            401: ErrorSerializer,
            404: ErrorSerializer,
            413: ErrorSerializer,
            415: ErrorSerializer,
        },
    )
    def put(self, request, client_id):
        found = own_request(request, client_id)
        if not isinstance(request.data, bytes):  # an empty body is parsed as {}
            raise InvalidPhoto("The request body is empty. Send the JPEG bytes.")
        photo = strip_metadata(request.data)
        if found.photo:
            found.photo.delete(save=False)
        found.photo.save("photo.jpg", ContentFile(photo), save=False)
        found.touch(photo=found.photo)
        return Response(status=status.HTTP_204_NO_CONTENT)


class AgrovetMessageListView(APIView):
    @extend_schema(
        tags=["agrovets"],
        operation_id="listAgrovetMessages",
        summary="Messages on one request, oldest first",
        parameters=[SINCE],
        responses={
            200: AgrovetMessageSerializer(many=True),
            400: ErrorSerializer,
            401: ErrorSerializer,
            404: ErrorSerializer,
        },
    )
    def get(self, request, client_id):
        found = own_request(request, client_id)
        since = since_of(request)
        messages = found.messages.select_related("request")
        if since:
            messages = messages.filter(created_at__gt=since)
        return Response(AgrovetMessageSerializer(messages, many=True).data)

    @extend_schema(
        tags=["agrovets"],
        operation_id="sendAgrovetMessage",
        summary="Send a message (idempotent on client_id)",
        request=AgrovetMessageCreateSerializer,
        responses={
            201: AgrovetMessageSerializer,
            200: OpenApiResponse(AgrovetMessageSerializer, description="Already stored (same client_id)"),
            400: ErrorSerializer,
            401: ErrorSerializer,
            404: ErrorSerializer,
            409: ErrorSerializer,
        },
    )
    def post(self, request, client_id):
        found = own_request(request, client_id)
        body = AgrovetMessageCreateSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data

        existing = self._existing(data["client_id"], found)
        if existing:
            return Response(AgrovetMessageSerializer(existing).data)
        if found.status == RequestStatus.CLOSED:
            raise RequestClosed()
        message = AgrovetMessage(
            client_id=data["client_id"], request=found, sender=Sender.FARMER, text=data["text"]
        )
        try:
            with transaction.atomic():
                message.save()
        except IntegrityError:
            existing = self._existing(data["client_id"], found)
            if existing:
                return Response(AgrovetMessageSerializer(existing).data)
            raise
        return Response(AgrovetMessageSerializer(message).data, status=status.HTTP_201_CREATED)

    @staticmethod
    def _existing(client_id, agrovet_request):
        message = AgrovetMessage.objects.filter(client_id=client_id).select_related("request").first()
        if message and message.request_id != agrovet_request.pk:
            raise ClientIdConflict()
        return message
