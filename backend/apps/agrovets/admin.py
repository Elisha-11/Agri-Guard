from django import forms
from django.contrib import admin, messages

from .models import (
    Agrovet,
    AgrovetMessage,
    AgrovetRegistration,
    AgrovetReply,
    AgrovetRequest,
    RegistrationStatus,
)


@admin.register(Agrovet)
class AgrovetAdmin(admin.ModelAdmin):
    list_display = ["name", "town", "district", "province", "is_approved"]
    list_filter = ["is_approved", "province"]
    search_fields = ["name", "town", "district"]
    raw_id_fields = ["staff"]


class RegistrationForm(forms.ModelForm):
    class Meta:
        model = AgrovetRegistration
        fields = ["status", "rejection_reason"]

    def clean(self):
        data = super().clean()
        reason = (data.get("rejection_reason") or "").strip()
        if data.get("status") == RegistrationStatus.REJECTED and not reason:
            self.add_error("rejection_reason", "Say why, so the shop knows what to fix.")
        return data


@admin.register(AgrovetRegistration)
class AgrovetRegistrationAdmin(admin.ModelAdmin):
    """Set the status to Approved or Rejected and save. A decision is final: suspend a shop on its own page.

    Check that the person really works at the shop first: staff see what farmers share with it.
    """

    form = RegistrationForm
    list_display = ["name", "town", "district", "contact_name", "phone", "status", "created_at"]
    list_filter = ["status", "province"]
    search_fields = ["name", "town", "phone", "contact_name"]
    ordering = ["-created_at"]
    details = [
        "name",
        "town",
        "district",
        "province",
        "contact_name",
        "phone",
        "shop_phone",
        "whatsapp",
        "created_at",
    ]
    review = ["reviewed_by", "reviewed_at", "agrovet"]
    fields = [*details, "status", "rejection_reason", *review]

    def get_readonly_fields(self, request, obj=None):
        decided = obj is not None and obj.status != RegistrationStatus.PENDING
        return self.fields if decided else [*self.details, *self.review]

    def has_add_permission(self, request):
        return False

    def save_model(self, request, obj, form, change):
        decision = form.cleaned_data.get("status")
        if decision == RegistrationStatus.APPROVED:
            done = obj.approve(request.user)
        elif decision == RegistrationStatus.REJECTED:
            done = obj.reject(request.user, form.cleaned_data["rejection_reason"].strip())
        else:
            return  # still waiting: nothing to save
        if not done:
            self.message_user(request, "Someone else has already decided this one.", messages.WARNING)


class AppendOnlyInline(admin.StackedInline):
    """New rows can be added; what was already sent to the farmer's phone can't be changed."""

    extra = 0

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class ReplyInline(AppendOnlyInline):
    model = AgrovetReply


class MessageInline(AppendOnlyInline):
    """Messages added here are always from the agrovet."""

    model = AgrovetMessage
    fields = ["sender", "text", "lang", "created_at"]
    readonly_fields = ["sender", "created_at"]


@admin.register(AgrovetRequest)
class AgrovetRequestAdmin(admin.ModelAdmin):
    """Staff pass on what the agrovet says as a reply or message. The farmer's account is never shown here,
    only `contact`, which respects `share_phone`.
    """

    list_display = ["created_at", "agrovet", "crop", "disease", "district", "status", "contact"]
    list_filter = ["status", "crop", "agrovet"]
    list_select_related = ["agrovet", "disease", "farmer"]
    actions = ["mark_seen"]
    inlines = [ReplyInline, MessageInline]
    fields = [
        "agrovet",
        "crop",
        "disease",
        "prediction_status",
        "description",
        "district",
        "contact",
        "photo",
        "status",
        "created_at",
        "updated_at",
    ]
    readonly_fields = fields

    @admin.display(description="farmer's phone")
    def contact(self, obj):
        return obj.shared_phone or "not shared"

    @admin.action(description="Mark as seen by the agrovet")
    def mark_seen(self, request, queryset):
        for item in queryset:
            item.mark_seen()

    def has_add_permission(self, request):
        return False
