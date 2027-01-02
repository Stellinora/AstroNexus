/**
 * Fixed identities for the standalone updater helper.
 *
 * Nothing in this file may be supplied by the cloud or by a request file: the official
 * repository, release tag prefix, asset names and report states are compiled into the helper.
 */
export const HELPER_VERSION = "0.1.0";
export const HELPER_SCHEMA_VERSION = 1;

/** The only repository the helper ever downloads client releases from. */
export const OFFICIAL_REPOSITORY = "Stellinora/AstroNexus";
export const RELEASE_TAG_PREFIX = "client-v";
export const PACKAGE_NAME = "@astronexus/dsh-client-agent";
export const TARBALL_PREFIX = "astronexus-client-";
export const MANIFEST_SCHEMA_VERSION = 2;
export const ALLOWED_CHANNEL = "stable";
export const ALLOWED_DISTRIBUTION = "github-release";

/** Device -> cloud report states. `succeeded` is deliberately absent: hello confirms success. */
export const REPORT_STATES = Object.freeze([
  "accepted",
  "downloading",
  "verified",
  "installing",
  "restart_pending",
  "failed",
  "rolled_back",
]);
export const TERMINAL_REPORT_STATES = Object.freeze(["failed", "rolled_back"]);

/** Cloud job states that mean the helper must stop without touching the profile. */
export const TERMINAL_JOB_STATES = Object.freeze([
  "succeeded",
  "failed",
  "rolled_back",
  "cancelled",
  "expired",
]);

export const REQUEST_SCHEMA_VERSION = 1;
export const RESULT_SCHEMA_VERSION = 1;

/** Keys a local request file must never carry; profile/DSH paths stay in helper config. */
export const FORBIDDEN_REQUEST_FIELDS = Object.freeze([
  "url",
  "packageUrl",
  "manifestUrl",
  "tarballUrl",
  "command",
  "argv",
  "profile",
  "dshHome",
  "dshBin",
  "restart",
  "installCommand",
]);

export const MAX_MANIFEST_BYTES = 1024 * 1024;
export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_RESULT_BYTES = 64 * 1024;
export const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
export const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;
export const DEFAULT_REPORT_TIMEOUT_MS = 15_000;
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_HEALTH_INTERVAL_MS = 5_000;
export const DEFAULT_DETACHED_STOP_TIMEOUT_MS = 15_000;
export const DEFAULT_DETACHED_START_TIMEOUT_MS = 5_000;
export const DEFAULT_DETACHED_START_GRACE_MS = 2_000;

/** Public key file shared with the cloud verifier. */
export const TRUSTED_KEYS_SCHEMA_VERSION = 1;
