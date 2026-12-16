//! Other platforms: winvm runs only on macOS, so nothing is posted.

use crate::model::{Availability, Delivery, Notice, Permission};

const REASON: &str = "notifications are only implemented on macOS";

pub(crate) fn availability() -> Availability {
    Availability::Unavailable {
        reason: REASON.into(),
    }
}

pub(crate) async fn permission() -> Result<Permission, String> {
    Err(REASON.into())
}

pub(crate) async fn request_permission() -> Result<Permission, String> {
    Err(REASON.into())
}

pub(crate) async fn show(_notice: Notice) -> Delivery {
    Delivery::Unavailable {
        reason: REASON.into(),
    }
}
