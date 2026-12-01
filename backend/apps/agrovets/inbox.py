"""The agrovet's side: staff read their shop's open requests and reply (ADR 0021, contract 0.7.0).

Staff are ordinary accounts (phone + SMS code) linked to a shop in the admin. The link is checked on every
call, so removing someone, or suspending the shop, takes effect at once.
"""

from django.db import IntegrityError, transaction
from django.http import FileResponse
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework import exceptions, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.serializers import ErrorSerializer
from apps.farms.views import ClientIdConflict

from .models import AgrovetReply, AgrovetRequest, RequestStatus
from .serializers import AgrovetReplySerializer, InboxItemSerializer, InboxReplyCreateSerializer
from .views import RequestClosed


class NotAgrovetStaff(exceptions.PermissionDenied):
    default_detail = "This account does not work for an agrovet."
    default_code = "not_agrovet_staff"


def requests_for(user):
    """Requests to the approved shops this account works for."""
    return AgrovetRequest.objects.filter(agrovet__in=user.staffed_agrovets.filter(is_approved=True))


def staff_request(user, client_id, *, lock=False):
    """One request, or 404, which is also what anyone outside the shop sees."""
    requests = requests_for(user)
    if lock:
        requests = requests.select_for_update()
    found = requests.filter(client_id=client_id).first()
    if found is None:
        raise exceptions.NotFound("No request with this client_id.")
    return found


class InboxView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(
        tags=["agrovets"],
        operation_id="listAgrovetInbox",
        summary="Open requests to the shops this account works for, oldest first",
        responses={200: InboxItemSerializer(many=True), 401: ErrorSerializer, 403: ErrorSerializer},
    )
    def get(self, request):
        if not request.user.staffed_agrovets.filter(is_approved=True).exists():
            raise NotAgrovetStaff()
        requests = (
            requests_for(request.user)
            .exclude(status=RequestStatus.CLOSED)
            .select_related("agrovet", "farmer")
            .prefetch_related("replies", "messages__request")
            .order_by("created_at")
        )
        return Response(InboxItemSerializer(requests, many=True).data)


class InboxSeenView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(
        tags=["agrovets"],
        operation_id="markAgrovetRequestSeen",
        summary="Staff opened the request (repeating is a success)",
        request=None,
        responses={204: OpenApiResponse(description="Marked"), 401: ErrorSerializer, 404: ErrorSerializer},
    )
    @transaction.atomic
    def post(self, request, client_id):
        staff_request(request.user, client_id, lock=True).mark_seen()
        return Response(status=status.HTTP_204_NO_CONTENT)


class InboxPhotoView(APIView):
    """Through the API rather than a media URL, so only the shop the farmer chose can open it."""

    permission_classes = [IsAuthenticated]

    @extend_schema(
        tags=["agrovets"],
        operation_id="getAgrovetRequestPhoto",
        summary="The photo the farmer shared",
        responses={(200, "image/jpeg"): OpenApiTypes.BINARY, 401: ErrorSerializer, 404: ErrorSerializer},
    )
    def get(self, request, client_id):
        found = staff_request(request.user, client_id)
        # Closing a request ends the shop's access to what was shared with it.
        if not found.photo or found.status == RequestStatus.CLOSED:
            raise exceptions.NotFound("No photo on this request.")
        return FileResponse(
            found.photo.open("rb"), content_type="image/jpeg", headers={"Cache-Control": "private, no-store"}
        )


class InboxReplyView(APIView):
    """201 new, 200 already sent by this account, 409 `request_closed` or `conflict`."""

    permission_classes = [IsAuthenticated]

    @extend_schema(
        tags=["agrovets"],
        operation_id="replyToAgrovetRequest",
        summary="Reply (idempotent on client_id)",
        request=InboxReplyCreateSerializer,
        responses={
            201: AgrovetReplySerializer,
            200: OpenApiResponse(AgrovetReplySerializer, description="Already stored (same client_id)"),
            400: ErrorSerializer,
            401: ErrorSerializer,
            404: ErrorSerializer,
            409: ErrorSerializer,
        },
    )
    def post(self, request, client_id):
        staff_request(request.user, client_id)  # 404 before anything else
        body = InboxReplyCreateSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = dict(body.validated_data)
        reply_id = data.pop("client_id")

        try:
            with transaction.atomic():
                # Locked, so a farmer closing it at the same moment is either before or after this reply.
                found = staff_request(request.user, client_id, lock=True)
                existing = self._existing(reply_id, found, request.user)
                if existing:
                    return Response(AgrovetReplySerializer(existing).data)
                if found.status == RequestStatus.CLOSED:
                    raise RequestClosed()
                reply = AgrovetReply.objects.create(
                    client_id=reply_id,
                    request=found,
                    replied_by=request.user,
                    lang=request.user.preferred_language,
                    **data,
                )
        except IntegrityError as exc:
            # The same id on another request, sent at the same moment: the row lock does not cover that.
            raise ClientIdConflict() from exc
        return Response(AgrovetReplySerializer(reply).data, status=status.HTTP_201_CREATED)

    @staticmethod
    def _existing(reply_id, agrovet_request, user):
        reply = AgrovetReply.objects.filter(client_id=reply_id).first()
        if reply and (reply.request_id != agrovet_request.pk or reply.replied_by_id != user.pk):
            raise ClientIdConflict()
        return reply
