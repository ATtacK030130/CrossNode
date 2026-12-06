// Reuse the same creation-time Job Object and pipe ownership as command jobs.
// A separate executable permits upgrades while the command/lock helper is open.
include!("../main.rs");
