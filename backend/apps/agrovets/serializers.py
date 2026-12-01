"""Contract schemas `Agrovet`, `AgrovetRequest*`, `AgrovetReply` and `AgrovetMessage*`.

Times are always written in UTC ("Z"): the phone compares and sorts them as text alongside its own.
"""

from datetime import UTC

from rest_framework import serializers

from apps.core.choices import Crop
from apps.core.serializers import GeoPointField

from .models import (
    DESCRIPTION_MAX_LENGTH,
    MESSAGE_MAX_LENGTH,
    REQUEST_PREDICTION_STATUSES,
    Agrovet,
    AgrovetMessage,
    AgrovetReply,
    AgrovetRequest,
)


def utc():
    return serializers.DateTimeField(default_timezone=UTC, read_only=True)


class BlankAsNull(serializers.CharField):
    """Contract `string | null`, stored as ""."""

    def __init__(self, **kwargs):
        super().__init__(read_only=True, **kwargs)

    def to_representation(self, value):
        return value or None


class AgrovetSerializer(serializers.ModelSerializer):
    location = GeoPointField(read_only=True)
    phone = BlankAsNull()
    whatsapp = BlankAsNull()
    updated_at = utc()

    class Meta:
        model = Agrovet
        fields = [
            "id",
            "name",
            "town",
            "district",
            "province",
            "location",
            "phone",
            "whatsapp",
            "updated_at",
        ]
        read_only_fields = fields


class AgrovetRequestCreateSerializer(serializers.Serializer):
    client_id = serializers.UUIDField()
    agrovet_id = serializers.UUIDField()
    crop = serializers.ChoiceField(choices=Crop)
    description = serializers.CharField(
        max_length=DESCRIPTION_MAX_LENGTH, allow_blank=True, required=False, default=""
    )
    class_id = serializers.CharField(max_length=64, required=False)
    prediction_status = serializers.ChoiceField(choices=REQUEST_PREDICTION_STATUSES, required=False)
    district = serializers.CharField(max_length=60, required=False)
    share_phone = serializers.BooleanField(default=False)
    diagnosis_client_id = serializers.UUIDField(required=False)


class AgrovetReplySerializer(serializers.ModelSerializer):
    price = serializers.SerializerMethodField()
    product = serializers.SerializerMethodField()
    template_key = BlankAsNull()
    created_at = utc()

    class Meta:
        model = AgrovetReply
        fields = [
            "id",
            "created_at",
            "in_stock",
            "price",
            "product",
            "visit_farm",
            "template_key",
            "text",
            "lang",
        ]

    def get_price(self, reply) -> dict | None:
        if reply.price_amount is None:
            return None
        return {"amount": float(reply.price_amount), "currency": "ZMW"}

    def get_product(self, reply) -> dict | None:
        return {"id": None, "name": reply.product_name} if reply.product_name else None


class AgrovetRequestSerializer(serializers.ModelSerializer):
    agrovet_id = serializers.UUIDField(read_only=True)
    class_id = serializers.CharField(source="disease_id", allow_null=True, read_only=True)
    prediction_status = BlankAsNull()
    district = BlankAsNull()
    has_photo = serializers.SerializerMethodField()
    last_message_at = utc()
    created_at = utc()
    updated_at = utc()
    replies = AgrovetReplySerializer(many=True, read_only=True)

    class Meta:
        model = AgrovetRequest
        fields = [
            "client_id",
            "agrovet_id",
            "crop",
            "description",
            "class_id",
            "prediction_status",
            "district",
            "share_phone",
            "has_photo",
            "status",
            "last_message_at",
            "created_at",
            "updated_at",
            "replies",
        ]
        read_only_fields = fields

    def get_has_photo(self, obj) -> bool:
        return bool(obj.photo)


class AgrovetMessageCreateSerializer(serializers.Serializer):
    client_id = serializers.UUIDField()
    text = serializers.CharField(max_length=MESSAGE_MAX_LENGTH)


class AgrovetMessageSerializer(serializers.ModelSerializer):
    request_client_id = serializers.UUIDField(source="request.client_id", read_only=True)
    template_key = BlankAsNull()
    lang = BlankAsNull()
    created_at = utc()

    class Meta:
        model = AgrovetMessage
        fields = [
            "id",
            "client_id",
            "request_client_id",
            "sender",
            "text",
            "template_key",
            "lang",
            "created_at",
        ]
        read_only_fields = fields


class InboxItemSerializer(AgrovetRequestSerializer):
    """A request as the agrovet sees it: what the farmer shared, and never who they are."""

    agrovet_name = serializers.CharField(source="agrovet.name", read_only=True)
    farmer_phone = BlankAsNull(source="shared_phone")
    messages = AgrovetMessageSerializer(many=True, read_only=True)

    class Meta(AgrovetRequestSerializer.Meta):
        fields = [*AgrovetRequestSerializer.Meta.fields, "agrovet_name", "farmer_phone", "messages"]
        read_only_fields = fields


class InboxReplyCreateSerializer(serializers.Serializer):
    client_id = serializers.UUIDField()
    in_stock = serializers.BooleanField(required=False, allow_null=True, default=None)
    price_amount = serializers.DecimalField(
        max_digits=9, decimal_places=2, min_value=0, required=False, allow_null=True, default=None
    )
    product_name = serializers.CharField(max_length=80, required=False, allow_blank=True, default="")
    visit_farm = serializers.BooleanField(required=False, default=False)
    text = serializers.CharField(max_length=MESSAGE_MAX_LENGTH, required=False, allow_blank=True, default="")

    def validate(self, data):
        said = data["in_stock"] is not None or data["price_amount"] is not None
        if not (said or data["product_name"] or data["visit_farm"] or data["text"]):
            raise serializers.ValidationError({"text": ["Say something in the reply."]})
        return data
