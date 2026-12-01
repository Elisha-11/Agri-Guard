"""Agrovet directory, farmers' requests to agrovets, replies and messages (ADR 0020, contract 0.6.0)."""

import uuid

from django.conf import settings
from django.contrib.auth import get_user_model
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
    staff = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        blank=True,
        related_name="staffed_agrovets",
        help_text="Accounts that see this shop's requests and reply in the app. They sign in by phone.",
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta(GeoPointMixin.Meta):
        ordering = ["name"]

    def __str__(self):
        return f"{self.name} ({self.town})"


class RegistrationStatus(models.TextChoices):
    """Contract `AgrovetRegistration.status`."""

    PENDING = "pending", "Waiting for review"
    APPROVED = "approved", "Approved"
    REJECTED = "rejected", "Rejected"


class AgrovetRegistration(models.Model):
    """A shop asking to join (ADR 0022). Reviewed in the admin; a decision is final.

    Approving creates the shop and lets the registered number sign in to it.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    client_id = models.UUIDField(unique=True, help_text="UUIDv4 from the phone; the idempotency key.")
    phone = models.CharField(
        "sign-in number",
        max_length=13,
        validators=[validate_zambian_phone],
        db_index=True,
        help_text="Proved by SMS code when registering.",
    )
    contact_name = models.CharField(max_length=80)
    name = models.CharField("shop name", max_length=80)
    town = models.CharField(max_length=60)
    district = models.CharField(max_length=60)
    province = models.CharField(max_length=40)
    shop_phone = models.CharField(max_length=13, blank=True, help_text="Shown to farmers.")
    whatsapp = models.CharField(max_length=13, blank=True, help_text="Shown to farmers.")
    status = models.CharField(
        max_length=10, choices=RegistrationStatus, default=RegistrationStatus.PENDING, db_index=True
    )
    rejection_reason = models.CharField(
        max_length=200, blank=True, help_text="Shown to the shop. Needed when rejecting."
    )
    agrovet = models.ForeignKey(
        Agrovet,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        editable=False,
        related_name="registrations",
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, editable=False, related_name="+"
    )
    reviewed_at = models.DateTimeField(null=True, editable=False)
    created_at = models.DateTimeField(default=timezone.now, editable=False)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["phone"],
                condition=models.Q(status="pending"),
                name="agrovets_one_pending_registration_per_phone",
            ),
        ]

    def __str__(self):
        return f"{self.name} ({self.town})"

    def _decide(self, reviewer, **changes):
        changes.update(reviewed_by=reviewer, reviewed_at=timezone.now())
        for field, value in changes.items():
            setattr(self, field, value)
        self.save(update_fields=list(changes))

    def _still_pending(self):
        """Lock the row and re-read it, so two admins can't decide the same registration."""
        current = AgrovetRegistration.objects.select_for_update().get(pk=self.pk)
        return current.status == RegistrationStatus.PENDING

    @transaction.atomic
    def approve(self, reviewer):
        """Create the shop and link the account. Returns False if it was already decided."""
        if not self._still_pending():
            return False
        account_model = get_user_model()
        account = account_model.objects.filter(phone=self.phone).first()
        if account is None:
            account = account_model.objects.create_user(phone=self.phone, display_name=self.contact_name)
        shop = Agrovet.objects.create(
            name=self.name,
            town=self.town,
            district=self.district,
            province=self.province,
            phone=self.shop_phone,
            whatsapp=self.whatsapp,
            is_approved=True,
        )
        shop.staff.add(account)
        self._decide(reviewer, status=RegistrationStatus.APPROVED, agrovet=shop, rejection_reason="")
        return True

    @transaction.atomic
    def reject(self, reviewer, reason):
        if not self._still_pending():
            return False
        self._decide(reviewer, status=RegistrationStatus.REJECTED, rejection_reason=reason)
        return True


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
    """What the agrovet offers, from its staff in the app (ADR 0021) or entered in the admin."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    client_id = models.UUIDField(
        unique=True,
        null=True,
        editable=False,
        help_text="From the staff member's phone; null from the admin.",
    )
    replied_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, editable=False, related_name="+"
    )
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
