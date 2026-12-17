English | [中文](README.zh-CN.md)

# ComfyReel

**ComfyReel: a professional-grade, open-source infinite canvas solution for creative work, built on ComfyUI.**

A free, open-source AI film and video canvas that runs inside your own ComfyUI. Scripts, characters, shots, clips, music and voices are nodes on one canvas; ComfyReel Agent works on it with you; every image, video and audio model runs on your GPU or on other ComfyUI machines on your network.

Documentation with screenshots for every feature: **[comfyreel.org](https://comfyreel.org)** (English and Chinese).

![A short film on the ComfyReel canvas: story, script, characters, shot images, shot videos, a smart edit and the final cut](docs-site/images/canvas.webp)

## What it does

- **Canvas**: text, image, video, audio, script, smart edit, 3D Director and reference nodes; links are references; groups, presets, a storyboard view, version history and trash.
- **Generate**: Qwen Image 2.1 and Z-Image Turbo images; MiniMax H3 video with synced audio (text, image, first / last frame, all-round reference, audio-driven, multi-shot, keyframes, long video); film direction pickers for style, palette, composition, camera and rhythm.
- **Image tools**: angles, relight, grids and sheets, upscale, expand, inpaint, erase, remove background, vectorize, element edit, layers, mockup, panoramas.
- **Video tools**: final takes from drafts, reshoot, extend, a two-step video edit (edit one frame, then apply it to the clip), subtitle and object removal, matting, motion capture, audio separation, a title-opening editor.
- **Audio**: music, sound effects, voice-over, voice cloning, voice design and 26 built-in voices.
- **Script and storyboard**: from an outline, a story or a reference video to shots, assets, shot images, videos and voice-overs.
- **Smart edit**: a multi-track timeline with AI editing, titles and subtitles; export to MP4, Premiere or CapCut.
- **3D Director**: block scenes with figures, props, lights and cameras, record moves, use a phone as a camera.
- **Characters**: character studio, a built-in cast of twelve characters, subject library.
- **ComfyReel Agent and MCP**: Claude Code, Codex, Qwen Code, DeepSeek Harness, Hermes, CodeBuddy, OpenCode, Antigravity or a local LLM can drive every feature; any local MCP client can too.

![Video edit: the source clip, the edited reference frame and the edited clip](docs-site/images/video-edit-chain.webp)

## Install

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/jtydhr88/ComfyReel
pip install -r ComfyReel/requirements.txt
```

Restart ComfyUI and open `http://127.0.0.1:8188/comfyreel/` (your ComfyUI address and port). The 3D Director's characters and motions come with ComfyReel. The font library downloads by itself the first time you open a text tool (about 95 MB). Details: [Getting started](https://comfyreel.org/guides/getting-started).

## Models

Install the models for the features you use. Qwen Image 2.1 covers image generation and most image tools, MiniMax H3 covers video; the menus mark anything missing with the file name. The full list of files, folders and node packs, with a quick-reference table per feature, is on the [Models](https://comfyreel.org/guides/models) page. Text, scripts and ComfyReel Agent use an agent on this machine; see [ComfyReel Agent](https://comfyreel.org/guides/agent).

Every model step can run your own ComfyUI workflow: see [Custom workflows](https://comfyreel.org/guides/custom-workflows). Any workflow can also become an action of your own, with its own inputs and settings, in a node toolbar, the model list or a Custom node: see [Custom actions](https://comfyreel.org/guides/custom-actions).

## Use

Start from the home page or an empty canvas, which offers ready-made setups such as **Words to picture** and **Story to shots**. The guides walk through each part:

[The canvas](https://comfyreel.org/guides/canvas) · [Generate](https://comfyreel.org/guides/generate) · [Image tools](https://comfyreel.org/guides/image-tools) · [Video tools](https://comfyreel.org/guides/video-tools) · [Audio](https://comfyreel.org/guides/audio) · [Script and storyboard](https://comfyreel.org/guides/script-storyboard) · [Smart edit](https://comfyreel.org/guides/timeline) · [3D Director](https://comfyreel.org/guides/director-3d) · [ComfyUI instances](https://comfyreel.org/guides/comfyui-instances)

## Known limits

- MiniMax H3 makes 5 to 15 s per clip; longer videos come from keyframes, long video or a soundtrack.
- Video edit, subject replace and restyle take clips up to 15 s; a boxed or brushed edit area needs a still camera.
- Subtitle removal handles burned-in Chinese and English subtitles.
- Pause marks in speech come out shorter than written.

More in [Troubleshooting and limits](https://comfyreel.org/guides/troubleshooting).

## Development

`npm install`, then `npm run dev` (Vite, proxied to `http://127.0.0.1:8188`, override with `COMFY_URL`), `npm run build` to rebuild `dist/`, `npm run check` for the full check suite and `npm run e2e` for the end-to-end replay against a fake ComfyUI. Python tests: `python -m pytest tests -c pyproject.toml`. The documentation site is in `docs-site/`.

The speech-denoise network in `nodes/vendor/mossformer2/` is ported from [ClearerVoice-Studio](https://github.com/modelscope/ClearerVoice-Studio) (Apache-2.0), and the Hybrid Demucs separation and phase vocoder in `nodes/vendor/torchaudio_ports/` from [torchaudio](https://github.com/pytorch/audio) (MIT and BSD-2-Clause); their licenses and notices are in those folders.

## License

[GPL-3.0](LICENSE)
