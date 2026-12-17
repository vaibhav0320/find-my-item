# Project Brief – Find My Item

Self-hosted home organizer, written in Python, run on the owner's laptop on the home network (India).

## Core requirements
- Many people can each have a private account on one server; the home web server stores all data (FastAPI + SQLite).
- Hierarchical locations of arbitrary depth: room -> cabinet -> shelf -> box.
- Homes have multiple cabinets per room, including loft (ceiling) cabinets; each must be identifiable.
- A QR code per location (QR opens the location page).
- Items stored in locations, optional photo; search and list items.
- Small thumbnail for every location and item in lists.
- **API and frontend are strictly separate.** Frontend: no framework, no build step.
- **UI must be easy for older / non-technical people.**
- Later (out of scope now): Android/iOS app, AI features (photo -> item details), room sketch.

## Decisions
FastAPI, SQLite, laptop or single-container Docker/cloud deployment, **multi-user accounts** (e-mail + password, e-mailed 6-digit code before an account exists, per-account data isolation and quotas; no shared password / home-network bypass any more), arbitrary nesting, letter-style codes.
