# Verified static copies

Use the full CDN build and the matching publisher and verifier from a reviewed
revision. Keep the existing publish and public verification gates before staging.
Adoption is per repository. Verify broker checksums, workflow trust and the
published caller comparison before changing a pin.

| Site | Eligible copies | Compatibility check |
| --- | --- | --- |
| ModelViz | Model graph and five brand files | Load the graph and inspect the social image and icons. |
| EmbeddingViz | Six brand files | Check the social preview, icons and static origin build. |
| NesVibes | Published catalogs, games and licenses | Open a game and its license through both the app and the old link. |
| BigInJapan | Published Vite CSS and fonts | Check relative font loads. Keep Vite application code protected. |
| Bodybeat | Published stylesheet | Keep the worker on the application origin and the nine models in their existing CDN bundle. |
| Shelfer | Published CSS and modules | Exercise dynamic imports after authentication. |
| Chatex | Public app, stylesheet and QR module | Verify the QR digest and same-origin audio worklet. |

The packaging step derives exact temporary redirects from the existing public
allowlist. It compares each source with the build input and each publication
with its sealed digest before removing the copies. CSS can have different
source and CDN hashes when the packager rewrites relative asset references.
EmbeddingViz hands static files to a separate trusted assembler. That assembler
derives the six destinations from the file bytes and a fixed CDN hostname,
requires the matching URLs in the sealed document, and retains the original
files for builds without a CDN manifest. It accepts no caller-supplied routes.

Before promotion, fail on any missing or mismatched object. After promotion,
check old links without following redirects first. Expect 307 with a fixed
versioned location and revalidation, followed by the matching CDN bytes.
Unknown paths must not redirect. For protected hosts verify signed-out SSO
before testing redirects with an authenticated session. Keep application pages,
credentials, private bundles, workers and worklets behind the existing controls.

For rollback, restore the previous verified deployment, invalidate the
application hostname and verify its release marker, public graph, old links
and protected routes again. Keep both releases' immutable objects.
