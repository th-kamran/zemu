"""Model adapters. Each one fails gracefully when its packages are missing.

The app keeps them in ``app.state.adapters`` under these keys, so tests can
swap in fakes:

  "song"     -> ACE-Step   (generate, extend, supports_extend)
  "separate" -> Demucs     (separate)
  "lyrics"   -> Ollama     (lyrics)
  "sfx"      -> AudioLDM 2 (generate)
  "voice"    -> Seed-VC    (convert), an optional separate GPL-3.0 install

Every adapter has ``name``, ``status() -> (ok, message)``, ``warmup()`` and
``release()``.
"""

from __future__ import annotations

from typing import Any

from .base import AdapterUnavailable


def default_adapters(settings: Any) -> dict[str, Any]:
    from .acestep import AceStepAdapter
    from .audioldm2 import AudioLDM2Adapter
    from .demucs import DemucsAdapter
    from .ollama import OllamaAdapter
    from .seedvc import SeedVCAdapter

    return {
        "song": AceStepAdapter(),
        "separate": DemucsAdapter(timeout=settings.demucs_timeout),
        "lyrics": OllamaAdapter(settings.ollama_url, settings.ollama_model, settings.ollama_timeout),
        "sfx": AudioLDM2Adapter(),
        "voice": SeedVCAdapter(timeout=settings.seedvc_timeout),
    }


__all__ = ["AdapterUnavailable", "default_adapters"]
