# Agent Instructions

Read `SYSTEM_DEFINITION.csv` before making any change. It is Constellation's canonical description
of product behavior, architecture, release scope, implementation evidence, verification, milestones,
and known limitations.

When application behavior is unclear, consult the system definition first, then inspect the owning
implementation and its tests. If the intended behavior is still unspecified, ask the maintainer and
clarify the relevant requirement instead of inventing semantics.

## System definition discipline

- Every software change must update the affected row or rows in `SYSTEM_DEFINITION.csv` in the same
  change.
- Keep requirement descriptions, status, surface, Taskyon compatibility, implementation paths,
  verification evidence, milestones, sources, notes, and target releases synchronized with the
  resulting behavior.
- Use status to show the implementation and acceptance stage, not the feature's importance:
  - `planned`: the requirement has not been implemented.
  - `implemented`: code exists, but runnable automated acceptance checks are incomplete, failing, or not yet maintained. Record the remaining executable checks in `verification`.
  - `field-validation`: implemented and available automated checks have passed; only manual alpha acceptance and/or RC real-world field evidence remains. Record the exact pending phase, checklist and evidence in `verification` and `notes`.
  - `tracked`: all acceptance criteria, including required field validation, are satisfied and maintained focused regression tests run in the regular workflow. Name the tests and runner in `verification`.
- A one-off manual check is useful evidence but does not by itself qualify a requirement as `tracked`. Never use `field-validation` to hide runnable, incomplete sandbox/emulator checks; keep these `implemented` until they pass. Record remaining gaps and platform limits in `notes`.
- Treat `target_release` as product scope and `milestone` as implementation order. A prerequisite may
  belong to v1 even when its milestone is `foundation` or `web-preview`.

## Engineering rules

- Trace changes to the highest owning source and fix them there instead of patching symptoms.
- Preserve Taskyon protocol ownership. Until supported releases exist, Constellation may carry
  complete, provenance-recorded Taskyon package source snapshots under `vendor/taskyon`; generic
  fixes must be made in Taskyon first and then synchronized here without local divergence.
  Constellation never imports sibling workspace source or build artifacts and must not create a
  competing Taskyon wire protocol. Replace vendored workspace packages with released versions once
  they are available.
- Keep protocols small, typed, versioned, capability-scoped, and independent of transport placement.
- Prefer pure functions, explicit dependency passing, composition, immutable values, and visible
  side-effect boundaries. Keep runtime state out of module scope by default.
- Write or update the focused test before implementation when behavior changes. Use synthetic,
  redacted identities, coordinates, addresses, and paths in tests and diagnostics.
- For each reported issue, reproduce it through the simplest relevant path first (unit test,
  desktop dev app, or Android dev app), add a focused regression test, fix the owning cause, and
  rerun that test before claiming it is resolved. Record what remains unproved on real devices.
- If a test or dev-app run fails without enough evidence to identify the cause, add focused logging
  at the owning boundary, reproduce the failure, and use the resulting evidence to fix the root
  cause. Keep logs bounded and redacted; remove temporary instrumentation or retain only useful
  privacy-safe diagnostics.
- Never write raw coordinates, bearer capabilities, private peer addresses, keys, or personal
  identifiers to logs, filenames, crash reports, fixtures, or repository artifacts.
- Preserve unrelated worktree and index changes. Do not use destructive Git commands without an
  explicit request.
- Do not create Git commits or tags, push changes, merge branches, or publish releases unless the
  maintainer explicitly authorizes that specific operation. Requests to implement, fix, test,
  finish, or continue work do not imply permission to commit.
- Run the smallest relevant type checks, tests, diagnostics, and formatter checks after changes, and
  report both completed checks and environmental limitations.

Before changing Taskyon-owned packages or protocols, read the matching policies in the initialized
Taskyon repository and update Taskyon's own system definition when that repository changes.

## Release lifecycle: development → alpha → release candidate → stable

For every versioned release, follow this sequence (example target `0.1.0`):

1. **Development (`0.1.0-dev`) — implementation and feasible automated acceptance.**
   Finish all in-scope behavior and every check runnable in the **current execution
   environment**: tests (unit, integration, security-negative, browser/E2E, emulator),
   type/lint/static, version consistency, production build and packaging if available.
   Fix reproducible failures; never defer feasible automated work. Feasibility
   depends on the current execution environment (unprivileged container, privileged
   VPS, or host). Use capabilities actually available, not assumptions about sandboxes.
2. **Alpha (`0.1.0-alpha.1`) — CI packaging followed by manual pre-RC acceptance.**
   Once code and feasible local checks pass, a maintainer may explicitly authorize
   committing the reviewed source, creating an annotated alpha tag and pushing it.
   **Tag-triggered CI is the authoritative alpha packaging and signing gate.**
   The `v*` release workflow builds AppImage, Flatpak, signed Android APK/AAB and
   screenshots from the tagged commit, requires the package assets, generates
   checksums and automatically publishes a GitHub prerelease only if all required
   jobs pass.
   A tag push is a **publication attempt**, not a CI dry run. Do not require
   locally produced native packages, signing keys, GUI/bubblewrap privileges or
   hosted Pages verification before an authorized alpha tag when those capabilities
   are unavailable in the current runner; CI is intended to check them. CI failure
   means the alpha artifacts are **not accepted**. Inspect the logs, fix the issue
   and use a new immutable `-alpha.2` tag for changed source; never force-move a
   published tag. After successful CI, the maintainer tests actual-device
   install/upgrade, usability, sharing, recovery and realistic battery consumption.
   Publish rc.1 only after alpha acceptance.
3. **Release candidate (`0.1.0-rc.1`) — real-world field validation.**
   Freeze the accepted source and dependency revisions and publish immutable
   candidate artifacts with explicit authorization. Exercise real devices,
   networks, workloads, lifecycle, interoperability and applicable store review.
   Fix blockers, repeat affected automated and manual gates and issue `-rc.2`,
   etc. Do not rewrite published alpha or RC tags.
4. **Stable (`0.1.0`) — promote the accepted RC.**
   Require maintainer acceptance of field evidence and no release-blocking defects.
   Promote reviewed behavior apart from version/packaging changes and rerun CI
   and release checks. Behavior changes require another candidate.

Use numbered SemVer prereleases (`-alpha.1`, `-rc.1`), not `-a` or a beta stage.
Do not change versions, tags or release workflows without explicit authorization.

### Release evidence

- Record scope, status, test commands and environments, revisions, CI run URLs,
  CI artifacts/checksums and field evidence exclusively in `SYSTEM_DEFINITION.csv`.
  Do not create separate release plans, release-gate/readiness notes, temporary
  release handoffs or release-checklist documents. Retain operational, compliance,
  architecture and end-user documentation.
- Classify checks as **runnable here**, **tag-CI only**, or **physical/manual**.
  Run packaging locally on a capable VPS/host; lack of container privileges,
  graphical stack or local signing secrets is not a pre-tag alpha blocker.
  Document what is unverified locally and delegate it to tag CI. A failing CI
  packaging/signing job remains a failed acceptance gate; never claim a skip
  or incomplete build passed.
- A focused or historical pass on a dirty working tree is not CI evidence for
  the tagged commit. Use CI artifact checksums for published packages, not
  ephemeral `dist/` contents.
- Preparation, checks and readiness do not authorize staging, commits, tags,
  pushes or publication. Each is an explicitly authorized Git operation;
  pushing an alpha tag automatically attempts GitHub prerelease publication.
