"""Shared API-layer contract models for the local FastAPI backend.

Modules here hold request/record shapes that both ``pc.server`` and
``pc.workspace`` need without importing each other. They contain validation
and pure data handling only: no FastAPI routes, no persistence, no solvers.
"""
