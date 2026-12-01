from django.contrib import admin

from .models import Agrovet, AgrovetMessage, AgrovetReply, AgrovetRequest


@admin.register(Agrovet)
class AgrovetAdmin(admin.ModelAdmin):
    list_display = ["name", "town", "district", "province", "is_approved"]
    list_filter = ["is_approved", "province"]
    search_fields = ["name", "town", "district"]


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
