"""Agrovet directory, farmers' requests to agrovets, replies and messages (ADR 0020, contract 0.6.0)."""

import uuid

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models, transaction
from django.utils import timezone

from apps.core.choices import Crop, Language, PredictionStatus
from apps.core.models import GeoPointMixin
from apps.core.validators import validate_zambian_phone

MESSAGE_MAX_LENGTH = 1000
DESCRIPTION_MAX_LENGTH = 1000


class RequestStatus(models.TextChoices):
    """Contract `AgrovetRequest.status`."""

    SENT = "sent", "Sent"
    SEEN = "seen", "Seen"
    REPLIED = "replied", "Replied"
    CLOSED = "closed", "Closed"


class Sender(models.TextChoices):
    """Contract `AgrovetMessage.sender`."""

    FARMER = "farmer", "Farmer"
    AGROVET = "agrovet", "Agrovet"


# A photo can also have been rejected by the phone's quality check, which is not a diagnosis status.
REQUEST_PREDICTION_STATUSES = [*PredictionStatus.choices, ("rejected", "Photo rejected")]


class Agrovet(GeoPointMixin):
    """A shop. Only approved ones are listed or can receive requests; unticking suspends it."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=80)
    town = models.CharField(max_length=60)
    district = models.CharField(max_length=60)
    province = models.CharField(max_length=40)
    phone = models.CharField(max_length=13, blank=True, validators=[validate_zambian_phone])
    whatsapp = models.CharField(max_length=13, blank=True, validators=[validate_zambian_phone])
    is_approved = models.BooleanField(default=False, help_text="Listed in the app. Untick to suspend.")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta(GeoPointMixin.Meta):
        ordering = ["name"]

    def __str__(self):
        return f"{self.name} ({self.town})"


def request_photo_path(instance, filename):
    return f"agrovet-requests/{instance.client_id}.jpg"


class AgrovetRequest(models.Model):
    """A farmer's question to one agrovet. Holds only what the farmer chose to share."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    client_id = models.UUIDField(unique=True, help_text="UUIDv4 from the phone; the idempotency key.")
    farmer = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="agrovet_requests"
    )
    agrovet = models.ForeignKey(Agrovet, on_delete=models.PROTECT, related_name="requests")
    crop = models.CharField(max_length=20, choices=Crop)
    description = models.TextField(max_length=DESCRIPTION_MAX_LENGTH, blank=True)
    disease = models.ForeignKey("catalog.Disease", on_delete=models.PROTECT, null=True, blank=True)
    prediction_status = models.CharField(max_length=12, choices=REQUEST_PREDICTION_STATUSES, blank=True)
    district = models.CharField(max_length=60, blank=True)
    share_phone = models.BooleanField(default=False)
    diagnosis = models.ForeignKey("diagnoses.Diagnosis", on_delete=models.SET_NULL, null=True, blank=True)
    photo = models.FileField(upload_to=request_photo_path, blank=True)
    status = models.CharField(max_length=10, choices=RequestStatus, default=RequestStatus.SENT)
    last_message_at = models.DateTimeField(null=True, blank=True, editable=False)
    created_at = models.DateTimeField(default=timezone.now, editable=False)
    updated_at = models.DateTimeField(default=timezone.now, editable=False, db_index=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.crop} request to {self.agrovet.name}, {self.created_at:%Y-%m-%d}"

    @property
    def shared_phone(self):
        """The farmer's number if they chose to share it, else "". The only way the number may be shown."""
        return self.farmer.phone if self.share_phone else ""

    def touch(self, **changes):
        """Save changes and move `updated_at`, which is how the phone notices them (`?since=`)."""
        changes["updated_at"] = timezone.now()
        for field, value in changes.items():
            setattr(self, field, value)
        self.save(update_fields=list(changes))

    def mark_seen(self):
        if self.status == RequestStatus.SENT:
            self.touch(status=RequestStatus.SEEN)


class AgrovetReply(models.Model):
    """What the agrovet offers. Entered by staff in the admin until agrovets have their own sign-in."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(AgrovetRequest, on_delete=models.CASCADE, related_name="replies")
    in_stock = models.BooleanField(null=True, blank=True, help_text="Leave unknown if not said.")
    price_amount = models.DecimalField(
        "price (ZMW)",
        max_digits=9,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
    )
    product_name = models.CharField(max_length=80, blank=True)
    visit_farm = models.BooleanField(default=False)
    template_key = models.CharField(max_length=40, blank=True)
    text = models.TextField(max_length=MESSAGE_MAX_LENGTH, blank=True)
    lang = models.CharField(max_length=3, choices=Language, default=Language.ENGLISH)
    created_at = models.DateTimeField(default=timezone.now, editable=False)

    class Meta:
        ordering = ["created_at"]
        verbose_name_plural = "agrovet replies"

    def __str__(self):
        return f"Reply {self.created_at:%Y-%m-%d %H:%M}"

    @transaction.atomic
    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        # Locked and re-read, so a reply never reopens a request the farmer has just closed.
        request = AgrovetRequest.objects.select_for_update().get(pk=self.request_id)
        if request.status == RequestStatus.CLOSED:
            request.touch()
        else:
            request.touch(status=RequestStatus.REPLIED)


class AgrovetMessage(models.Model):
    """One message in a request's thread. Append-only."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    client_id = models.UUIDField(unique=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(AgrovetRequest, on_delete=models.CASCADE, related_name="messages")
    sender = models.CharField(max_length=10, choices=Sender, default=Sender.AGROVET)
    text = models.TextField(max_length=MESSAGE_MAX_LENGTH)
    template_key = models.CharField(max_length=40, blank=True)
    lang = models.CharField(max_length=3, choices=Language, blank=True)
    created_at = models.DateTimeField(default=timezone.now, editable=False)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        return f"{self.sender} {self.created_at:%Y-%m-%d %H:%M}"

    @transaction.atomic
    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        self.request.touch(last_message_at=self.created_at)
