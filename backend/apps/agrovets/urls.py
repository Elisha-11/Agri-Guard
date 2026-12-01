from django.urls import path

from . import inbox, registration, views

urlpatterns = [
    path("agrovets/", views.AgrovetListView.as_view(), name="agrovets"),
    path("agrovet-requests/", views.AgrovetRequestListView.as_view(), name="agrovet-requests"),
    path(
        "agrovet-requests/<uuid:client_id>/close/",
        views.AgrovetRequestCloseView.as_view(),
        name="agrovet-request-close",
    ),
    path(
        "agrovet-requests/<uuid:client_id>/photo/",
        views.AgrovetRequestPhotoView.as_view(),
        name="agrovet-request-photo",
    ),
    path(
        "agrovet-requests/<uuid:client_id>/messages/",
        views.AgrovetMessageListView.as_view(),
        name="agrovet-request-messages",
    ),
    path("agrovet-registrations/", registration.RegistrationView.as_view(), name="agrovet-registrations"),
    path("agrovet-auth/verify/", registration.ShopVerifyView.as_view(), name="agrovet-auth-verify"),
    path("agrovet-inbox/", inbox.InboxView.as_view(), name="agrovet-inbox"),
    path("agrovet-inbox/<uuid:client_id>/seen/", inbox.InboxSeenView.as_view(), name="agrovet-inbox-seen"),
    path("agrovet-inbox/<uuid:client_id>/photo/", inbox.InboxPhotoView.as_view(), name="agrovet-inbox-photo"),
    path(
        "agrovet-inbox/<uuid:client_id>/replies/", inbox.InboxReplyView.as_view(), name="agrovet-inbox-reply"
    ),
]
