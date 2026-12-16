# Notification SDK and CLI plan

1. Add `api/notifications.ts`, the `notifications` resource, `client.notifications` and the exported types.
2. Add the `notification` (`notify`) command group; register it, its id source in `describe` and its service in `probe`.
3. Cover routes, bodies, `markAllRead` and the CLI input checks with unit tests.
4. Update the skill (command map and `references/notification.md`), README, README.zh and the command design doc.
5. Run lint, the unit tests and the build; check against a 0.3.0 platform, writing only to notifications published for the check.
