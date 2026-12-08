# Source

Copied from [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance/tree/main/skills/modern-web-guidance)
(plugin version 1.0.4, skill version `2026_12_03-43a3eefc`; Apache-2.0, see LICENSE). Docs:
<https://developer.chrome.com/docs/modern-web-guidance>.

The skill is only the SKILL.md: the 200+ guides live in the `modern-web-guidance` CLI, which the
skill fetches on demand, so a session needs network access to the npm registry.

How it applies here:

- Run the CLI with pnpm, not npm: `pnpx modern-web-guidance@latest search "<query>"` and
  `pnpx modern-web-guidance@latest retrieve "<id>"` (the SKILL.md itself prefers `pnpx` when pnpm is present).
- Use it for `dashboard/` work (HTML, CSS, client-side TS/React). Not for the Python logger.
- The guides are vanilla HTML/CSS/JS. When adapting them to React, keep this repo's React rules
  (no `useEffect` by default, `useSyncExternalStore` for subscriptions, refs for DOM calls such as
  `showModal()`) and the `vercel-react-best-practices` skill.

To update: copy `skills/modern-web-guidance/SKILL.md` from the upstream repo again and bump the
versions above. Alternative to this copy: `claude plugin marketplace add GoogleChrome/modern-web-guidance`
then `claude plugin install modern-web-guidance@googlechrome`.
