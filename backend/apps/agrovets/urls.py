from django.urls import path

from . import views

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
]
