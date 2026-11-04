"""Nemotron 3 inference and projection onto a single-speaker timeline."""
from pathlib import Path

import numpy as np
import torch


class Nemotron:
    def __init__(self, model_dir: Path):
        from transformers import AutoModelForAudioFrameClassification, AutoProcessor

        torch.set_num_threads(4)
        self.processor = AutoProcessor.from_pretrained(model_dir, local_files_only=True)
        self.model = AutoModelForAudioFrameClassification.from_pretrained(
            model_dir, local_files_only=True, dtype=torch.float16,
        ).cuda().eval()

    @torch.inference_mode()
    def turns(self, audio):
        extractor = self.processor.feature_extractor
        seconds_per_frame = extractor.hop_length / extractor.sampling_rate
        frames = len(audio) // extractor.hop_length
        inputs = self.processor(audio, sampling_rate=extractor.sampling_rate).to(
            self.model.device, dtype=self.model.dtype,
        )
        scores = self.model(**inputs).logits[0, :frames].float()
        if not torch.isfinite(scores).all():
            raise RuntimeError("Nemotron produced invalid speaker logits")
        # A positive logit corresponds to the upstream probability cutoff 0.5.
        # The existing transcript aligner expects one speaker at any instant.
        confidence, speaker = scores.max(dim=1)
        labels = torch.where(confidence > 0, speaker, -1).cpu().numpy()
        cuts = np.flatnonzero(np.r_[True, labels[1:] != labels[:-1], True])
        return [
            {"start": round(left * seconds_per_frame, 3),
             "end": round(right * seconds_per_frame, 3),
             "speaker": f"S{labels[left] + 1}"}
            for left, right in zip(cuts, cuts[1:]) if labels[left] >= 0
        ]
