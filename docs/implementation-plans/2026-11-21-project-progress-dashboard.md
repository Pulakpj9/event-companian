# Feature implementation plan for the project progress dashboard

- **Status:** Implemented and verified locally
- **Author:** Codex
- **Created and updated:** 2026-11-21
- **Owner:** Platform HTTP and repository maintainers
- **Related decision:** [Roadmap and release gates](../architecture/07-testing-roadmap.md).

## 1. Executive recommendation

Serve a lightweight, interactive dashboard and a validated JSON tracker under the existing API documentation opt-in. Maintain task status in one versioned file. Count completed tracked tasks equally and display the scope behind each percentage.

## 2. Problem statement and stakeholder context

Release scope lives in the roadmap and detailed outcomes live in implementation plans. The status of a partially shipped milestone is difficult to scan. Maintain a concise tracker that maps those materials to completed, in-progress and pending rows. Developers need searchable work details. Maintainers need phase-level progress and a reviewable activity record through Git. Success is an accurate status view that updates on the next poll after a source edit. There is no monetization requirement.

## 3. Existing architecture and codebase findings

Fastify generates OpenAPI from registered TypeBox route schemas. `API_DOCS_ENABLED` already controls local and access-controlled tools. The runtime compiles `src` to `dist` and the project keeps plans and roadmap content in `docs`. PostgreSQL holds product data and has no project-management domain.

## 4. Domain boundaries

The dashboard is repository tooling and owns no customer or tenant data. Phases and tasks are an operational read model maintained in `docs/project-progress/tracker.json`. Stable IDs cross-reference tasks to phases. The tracker records deliverable status, not hours, commercial readiness or date forecasts. Keep broader narrative in the roadmap and domain decisions in their plans.

## 5. Technical design and experience

Register `GET /project-progress` and `GET /api/v1/project-progress` only when docs are enabled. Both endpoints have Swagger descriptions and success and failure response schemas. The dashboard HTML loads from a fixed repository path and the data endpoint rereads and validates the fixed JSON file per request. Enforce valid phase references and unique phase and task IDs, cap the dataset via the schema, send non-cacheable responses, and log sanitized file errors with the normal request correlation. A malformed or unavailable source returns a recoverable 503. No database, API writes, external assets or new dependency are needed.

Show overall completion, a segmented status chart, and three status counts at the top. Use labeled phase bars with task counts for comparison. Keep search, status and phase filtering, expandable details, and bounded pagination available by keyboard. Favor readable type, explicit status labels and a compact layout that stacks on narrow screens. Announce load and failure states and retain last good counts if a refresh fails. Poll every 15 seconds when visible, refresh on return to the tab, and include a manual refresh action. Users edit the tracked file via their existing repo workflow, so task mutations are reviewed and deployment changes do not require a privileged write surface.

## 6. Alternatives and trade-offs

A database-backed task editor creates new access control, migrations and a second project-management workflow. Parsing prose status headings automatically cannot reliably identify pending items or distinguish a completed slice from a complete release. A static snapshot alone cannot show live changes. A versioned tracker requires maintainers to update it along with their plan and roadmap, but preserves explicit status and keeps the deployed view simple.

## 7. Delegation

Implement directly. The schema, tracker, route contracts and interface are one repository tooling slice.

## 8. Implementation sequence

Seed tasks from evidence, implement and document the read routes, build and visually verify the dashboard, then verify live source reads and OpenAPI output. Update the contributing workflow to require task status updates and Swagger schema changes whenever API routes change.

## 9. Testing strategy

Exercise opt-in behavior, HTML response, schema validity, case of unavailable data, source edits without restart, and generated OpenAPI response structures. Run repository lint, type check, build, unit, contract and PostgreSQL integration checks. Use the same dashboard layout for the in-thread preview with a snapshot and the served application with a live feed.

## 10. Rollout and rollback

Deploy the docs assets alongside the API when tooling is enabled. The routes default to disabled. Setting `API_DOCS_ENABLED=false` and restarting removes them. There is no migration or irreversible state.

## 11. Risks, assumptions and open questions

The tracker represents selected roadmap deliverables with equal weight. Changing task granularity changes the percentage. Published roadmap status stays separate from actual production readiness. Live polling detects edits to the file in the checkout running the server. A remote deployment needs the updated file from its normal deployment workflow.

## 12. Definition of done

A maintainer can find and filter work across statuses, see phase and overall progress, update the file while the API is running, and discover both routes in Swagger.

## 13. Implementation outcome

Delivered the opt-in dashboard, maintained roadmap tracker, both documented read endpoints and the contribution workflow. The preview is a snapshot of the same tracker and supports client-side filters. The served dashboard refreshes against its running checkout. No local environment values or migrations were changed.

- `npm run lint`, `npm run typecheck`, `npm run build` and `git diff --check` passed.
- `npm test` passed 48 tests, `npm run test:contract` passed 11 and `npm run test:integration` passed 16 on disposable PostgreSQL.
- `npm audit --audit-level=high` reported zero vulnerabilities.
- Browser preview scripts verified desktop filtering, task expansion and paging, plus mobile width, polling, refresh recovery, and preservation of previously loaded tasks on errors using a simulated feed. The HTTP contract suite tested real tracker edits and generated Swagger schemas.
- Implemented directly without delegation.
