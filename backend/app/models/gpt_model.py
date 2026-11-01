from dataclasses import dataclass
from typing import List, Union, Optional

from app.models.transcriber_model import TranscriptSegment


@dataclass
class GPTSource:
    segment: Union[List[TranscriptSegment], List]
    title: str
    tags:str
    screenshot: Optional[bool] = False
    link: Optional[bool] = False
    style: Optional[str] = None
    extras: Optional[str] = None
    _format: Optional[list] = None
    video_img_urls:  Optional[list] = None
    checkpoint_key: Optional[str] = None
    #: ``video`` keeps the original prompt path byte for byte; ``article`` swaps
    #: in the article template (no timeline, no fake timestamps).
    content_kind: Optional[str] = "video"
    #: article | short | image_only — decides the article structure/length rules.
    article_kind: Optional[str] = "article"
    #: semantic | heuristic | none — how much the source headings can be trusted.
    heading_source: Optional[str] = "none"
    #: Account/site name shown to the model instead of "视频".
    site: Optional[str] = ""

