Base: https://github.com/majd/ipatool/tree/6a06ec4f3238f63b127b6bea27fc1af35348582e (v2.8.3).
Retained: pkg/, internal/, module files and LICENSE.

Reviewed through 893e0439a7f1 on 2026-12-30. Applied 5094fc0c90dd for readable
Apple gateway errors and 893e0439a7f1 for authentication state synchronization.
Deferred 068435751f49 because macOS PKG support is outside the IPA workflow.
See ../upstream.json for the exact revisions.

Pastel already holds a per-device file lock across reading, changing and
saving encrypted state. The upstream client uses an in-process keychain
snapshot, so StateDirectory stays empty. A missing key returns os.ErrNotExist
to allow initial provisioning. Device state and cookies remain encrypted.

Pastel also synchronizes the parallel download test fixture handler assignment
with request handling to eliminate a race detected by go test -race. This is a
test-only patch.

For visionOS, Pastel resolves the account storefront's `realityDevice`
catalog entry and pins the native `xros` version before listing history or
preparing a download. The Vision product page remains a fallback. Regional
web redirects can lead to an iPhone landing page, and MDM can return the
iOS version of a universal app.

Pastel adds pkg/appstore/pastel_native.go. It prewarms Store AMD as
upstream Download does and separates preparation from local finalization.
Metadata travels as a binary plist inside the opaque JSON payload, preserving
integer/date/data types. Local finalization clears a stale SINF staging ZIP
before retrying, while retaining the downloaded raw archive.

NativeDownloadPlan contains account-specific authorization data. Pass it through
private pipes/in memory; never persist it unencrypted or include it in logs.
Review this adapter and deferred changes when updating the upstream revision.
