# Vision

Droidsembly is a free, open-source, local-first platform for AI-assisted software development. It enables individuals and teams to coordinate AI coding agents through an interactive 3D office and productivity dashboards.

Its mission is to turn software ideas into tested, working applications through multi-agent collaboration, GitHub integration, transparent costs and human supervision.

Droidsembly should become a reliable, accessible and provider-independent software development platform.

## Goals

### Priority 1 — Stability and performance (v0.5)
- Deliver the first stable release of Droidsembly.
- Improve 3D rendering performance and responsiveness.
- Investigate and resolve known performance and lifecycle issues (#39, #42, #109).
- Improve persistence, session recovery and graceful shutdown.
- Consolidate npm distribution and the release pipeline.
- Improve maintainability through incremental, justified refactoring.
- Keep Windows, macOS and Linux fully supported.

### Priority 2 — User experience (v0.6)
- Simplify installation, onboarding and updates.
- Introduce native desktop installation packages.
- Develop a lightweight desktop Command Center alongside the 3D office and Pocket.
- Improve accessibility, project dashboards and usage reports.
- Provide reusable project templates and guided application creation.

### Priority 3 — Advanced AI orchestration (v0.7)
- Introduce optional agent specializations while preserving generalist agents.
- Improve model selection based on capabilities, quality and cost.
- Introduce persistent, project-scoped knowledge and memory.
- Support configurable development workflows.
- Improve budget management and resource monitoring.

### Priority 4 — Cloud and collaboration (v0.8)
- Introduce authenticated multi-user collaboration.
- Improve isolated execution environments for agents.
- Support additional cloud worker providers.
- Introduce GitHub App integration.
- Support optional cloud-hosted offices while preserving local operation.

### Priority 5 — Ecosystem and adoption (v0.9–1.0)
- Build an extensible plugin and integration ecosystem.
- Strengthen documentation, tutorials and community participation.
- Improve product discoverability and adoption.
- Maintain a sustainable open-source development model.

Stability, reliability and performance take precedence over new functionality.
Version milestones are indicative and depend on verified acceptance criteria.

## Target users

- Solo developers who want to coordinate multiple AI coding agents.
- Software development teams seeking better productivity and visibility.
- Entrepreneurs and makers building applications with AI assistance.
- Open-source maintainers managing issues, contributions and quality assurance.
- Technical project managers supervising AI-assisted development.
- Users with limited programming experience who need guided application creation.

Users need simplicity, reliability, transparency, control over AI costs and confidence in the software produced.

## Principles

- Free and open source under the MIT license.
- Local-first architecture with optional cloud capabilities.
- Provider independence: support Claude Code, Codex, OpenCode and compatible future integrations.
- Human supervision and explicit approval for consequential actions.
- Small, focused and well-tested changes.
- Stability before feature expansion.
- Preserve backward compatibility wherever possible.
- Preserve existing user data, settings and project history.
- Keep public APIs and configuration contracts stable.
- Prefer reusable existing components over unnecessary abstractions.
- Maintain English and Italian language support.
- Keep the 3D office as a distinctive product experience.
- Make the application usable on both powerful and modest hardware.
- Measure performance improvements rather than assuming them.
- Make costs, limitations and errors transparent.

## Out of scope

- Converting the core application into a closed-source product.
- Mandatory subscriptions, paid activation or paid agent unlocks.
- Requiring a specific AI provider or cloud platform.
- Removing local-first operation.
- Unapproved deployments, releases, purchases or cloud resource creation.
- Autonomous offensive cybersecurity workflows or exploit development.
- Exposing unauthenticated office services to public networks.
- Destructive operations on repositories, user data or existing installations.
- Unrelated features that distract from the current roadmap.
- Large speculative rewrites without demonstrated technical need.
- Changes that weaken existing tests or quality gates to obtain passing results.
- Publishing credentials, private project data or sensitive diagnostic logs.

## Quality bar

- Every behavior change includes appropriate regression tests.
- Every change has clear acceptance criteria.
- TypeScript typechecking, automated tests and production builds pass before integration.
- GitHub CI is green before merge.
- Preserve existing assertions, test coverage and performance budgets.
- Investigate failures rather than repeatedly rerunning unchanged tests until they pass.
- Report negative results, known limitations and unresolved issues honestly.
- Verify visual changes in an isolated browser-based demo and provide screenshots.
- Validate performance changes through reproducible comparative benchmarks.
- Use isolated demo environments with simulated agents and GitHub activity.
- Never test against real user installations, profiles or production resources.
- Preserve cross-platform compatibility and existing installation behavior.
- Follow the repository's branch policy: focused branches from `dev`, pull requests targeting `dev`, and separately approved promotions to `main`.
- Releases, npm publication and production deployments require explicit maintainer approval.
- Document meaningful functional changes and update relevant English and Italian documentation.

## Protected areas

The following paths and topics always require human review and explicit approval.

### Protected paths

- `**/auth/**`
- `**/migrations/**`
- `.github/workflows/**`
- `LICENSE`
- `server/secrets.ts`
- `bin/environment.*`
- `bin/distribution.*`
- `bin/droidsembly.js`
- `scripts/office.mjs`
- `server/config.ts`
- `docs/BRANCH_WORKFLOW.md`

### Protected topics

- Authentication and authorization.
- Credentials, API keys, OAuth tokens and secret storage.
- Agent execution permissions and isolation boundaries.
- User privacy and sensitive data processing.
- Persistence schema changes and data migrations.
- Data deletion, backups and recovery procedures.
- Existing installation profiles and automatic updates.
- Payments, billing, monetization and licensing.
- Cloud resource provisioning and expenditure.
- Production deployment and public network access.
- npm publication, release tags and distribution channels.
- Branch protection, merge policies and CI quality gates.
- Major dependency upgrades affecting runtime compatibility.
- Changes to the Software Factory's autonomy and approval policies.

The factory must escalate protected changes to the maintainer and must never merge them autonomously.

