# ADR-0007: Collect feedback in Telegram

- **Date:** 2026-12-06
- **Status:** accepted

## Context

Riders need a way to report problems or share suggestions independently of their trip setup and chat questions. Operators need the original wording to investigate reports and prioritise improvements.

## Decision

`/feedback` accepts text inline or through a reply to the bot's prompt. The bot shows the text and asks the user to send or cancel it. A separate draft on the user row preserves the trip dialog. The repository consumes the draft and inserts the comment in one transaction.

The operator dashboard reads confirmed comments through a token-protected endpoint. The response exposes only the text and submission time. A foreign key removes comments when `/borrar` deletes the account. The bot handles the entire flow without a model call or a trace containing the comment.

## Alternatives considered

- A required category would help tally common topics and add a step to every submission. Start with free text and derive categories from the reports that arrive.
- Forwarding comments to an operator's Telegram chat would make them visible immediately and create another copy that `/borrar` would need to remove. The inbox keeps the review flow on the existing dashboard.

## Consequences

Operators can review feedback once the server has an inbox token. Submissions remain available in Postgres even when the inbox is disabled. Comments have one pending draft per user, with the most recent draft replacing the previous one.
