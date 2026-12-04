# Project Brief – Find My Item

Self-hosted home organizer, written in Python, run on the owner's laptop on the home network (India).

## Core requirements
- Home web server storing all data (FastAPI + SQLite).
- Hierarchical locations of arbitrary depth: room -> cabinet -> shelf -> box.
- Homes have multiple cabinets per room, including loft (ceiling) cabinets; each must be identifiable.
- A QR code per location (QR opens the location page).
- Items stored in locations, optional photo; search and list items.
- Small thumbnail for every location and item in lists.
- **API and frontend are strictly separate.** Frontend: no framework, no build step.
- **UI must be easy for older / non-technical people.**
- Later (out of scope now): Android/iOS app, AI features (photo -> item details), room sketch.

## Decisions
FastAPI, SQLite, laptop or single-container Docker/cloud deployment, passwordless on trusted home Wi-Fi + shared household password on public internet / cloud (`FMI_AUTH_MODE=home_bypass|always`), arbitrary nesting, letter-style codes.
