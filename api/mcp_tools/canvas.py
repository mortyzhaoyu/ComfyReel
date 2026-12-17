import asyncio
import time

from .. import chat_store
from ..bot_turns import broadcast
from ..mcp_commands import PageGone, owner, submit_command
from ._context import BOT_CHAT_ID, CLIENT, PROJECT
from .action_specs import ACTION_TOOLS
from .bot_tools import bot_turn_state, maybe_ask_run_approval
from .review import review_generation

WAIT_MAX_S = 170

_ID = {"type": "string", "description": "node id exactly as get_canvas returns it, e.g. i-3f9a2c1b7d4e"}
_IDS = {"type": "array", "items": {"type": "string"}}
_NUM = {"type": "number"}
_STR = {"type": "string"}
_SETTINGS = {
    "type": "object",
    "description": "keys depend on the node kind; unknown keys are rejected. "
                   "image: ratio (e.g. 16:9), quality (low, standard, high, ultra, max), resolution (1K, 2K, 4K), count (1-4), "
                   "background (auto, keep, transparent), seed, steps, size ([width, height]), direction, "
                   "loras ([{name, strength}], LoRA files from the LoRA list of the machine, strength 0-2, chained in order). "
                   "video: ratio, quality (fast, standard), resolution (480p, 720p, 1080p), duration (seconds), seed, "
                   "count (1-4 videos per run, each its own take with its own seed, spread over the ComfyUI machines; "
                   "a fixed seed gives seed, seed+1, ...), "
                   "camera (camera move id), cameras, effect, attachment, direction, "
                   "mode (frames uses connected images as first/last frame, the upper or left one first; swapFrames true starts from the other, "
                   "reference uses up to 9 connected images plus videos and audio as references, "
                   "cited in the prompt as <Picture 1>, <Video 1>, <Audio 1>; "
                   "keyframes makes one clip that passes through 2-8 linked images in order), "
                   "shots (multi-shot: 2-6 shots [{prompt, duration seconds >= 1}] cut in order inside one video; "
                   "the node prompt describes the whole scene, the total is the video length and must fit the model's "
                   "longest duration (15 s for minimax-h3); works in text, image and reference modes; null turns it off), "
                   "keyframes (with mode keyframes: [{node: linked image node id, at: seconds, prompt: what happens "
                   "from this keyframe to the next}] in playing order; the first is at 0, a missing at is spread evenly, "
                   "neighbours 1-14 s apart; duration (2-60 s) is the clip length and the clip continues after the last "
                   "keyframe when it is earlier than duration; linked images left out of the list follow at the end), "
                   "loras (as for image; chained after the H3 model in text, image, first/last frame, reference and "
                   "lip-sync modes, and used by extend, reshoot and subject modify on its clips). "
                   "audio: duration (seconds), voice (speech voice id), voiceRef, speed, emotion, intensity, pitch, volume, "
                   "stability, modify, soundEffect, lyrics. "
                   "script: ratio, preset. group and director3d: ratio. "
                   "direction (image and video) and the settings of a look node: style, lighting, styling, palette, "
                   "composition, rhythm (video only), camera {body, lens, focal, aperture}; "
                   "ids and the rules are under direction in list_models",
    "additionalProperties": True,
}
_NODE_FIELDS = {
    "name": _STR,
    "prompt": {"type": "string", "description": "generation prompt; English works best for image and video"},
    "text": {"type": "string", "description": "content of a text node, or the Markdown document of a screenplay (script node with \"# \" sections; "
                                              "edit its sections with write_screenplay, and replace the whole document only on the user's request)"},
    "model": {"type": "string", "description": "model id from list_models"},
    "settings": _SETTINGS,
    "x": _NUM, "y": _NUM,
}
_ACTION_FIELDS = {
    "action": {"type": "string", "description": "custom action id from list_actions (custom nodes)"},
    "params": {"type": "object", "additionalProperties": True, "description": "custom action params by label or key"},
}
_TOOLS_ENUM = ["upscale", "cutout", "outpaint", "angles", "relight", "panorama", "layers", "vectorize", "trace", "scene",
               "video_upscale", "extract_audio", "mute_video", "trim_video", "separate_audio", "remove_subtitles",
               "remove_object", "replace_text", "edit_video_frame", "edit_video"]


def _schema(properties: dict, required: list[str] = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


# An agent turn whose canvas page is closed waits this long for a page of the project to come back:
# as long as a question waits, under the turn's idle timeout and the agents' tool-call timeouts.
PAGE_WAIT_S = 540.0
PAGE_POLL_S = 2.0
# Commands that only read or wait, which can be sent again when their page closed before it answered.
RESENDABLE = ("wait_nodes", "get_canvas", "view_nodes", "get_timeline", "read_text", "read_screenplay", "read_script", "subjects", "list_models", "list_actions")


def _note_waiting_for_page() -> None:
    chat_id, state = bot_turn_state()
    if not chat_id or state is None:
        return
    block = {"type": "notice", "level": "info", "code": "page_waiting",
             "text": "The canvas page is closed: the agent waits for it to be opened again."}
    state.blocks.append(block)
    chat_store.update_message(chat_id, state.message_id, blocks=state.blocks)
    broadcast("turn_notice", {"chat_id": chat_id, "message_id": state.message_id, **block})


async def _wait_for_page(deadline: float) -> None:
    noted = False
    while owner(PROJECT.get(), CLIENT.get()) is None:
        if time.monotonic() >= deadline:
            raise ValueError(f"no ComfyReel page had the project open for {PAGE_WAIT_S / 60:.0f} minutes — "
                             "ask the user to open the canvas and try again")
        if not noted:
            _note_waiting_for_page()
            noted = True
        await asyncio.sleep(PAGE_POLL_S)


async def _submit(action: str, args: dict, timeout: float) -> dict:
    """Sends a command to the project's page. In an agent turn a closed page is waited for, and a read or wait
    whose page closed before answering is sent again once a page is back."""
    chat = BOT_CHAT_ID.get()
    if not chat:
        return await submit_command(action, args, PROJECT.get(), timeout, CLIENT.get())
    deadline = time.monotonic() + PAGE_WAIT_S
    while True:
        await _wait_for_page(deadline)
        try:
            return await submit_command(action, args, PROJECT.get(), timeout, CLIENT.get(), chat)
        except PageGone:
            if action not in RESENDABLE:
                raise


def _relay(action: str, *, timeout: float = 20.0, approval: str = ""):
    async def handler(args: dict) -> dict:
        report = None
        if approval == "review":
            ids, report = await review_generation([str(i) for i in args.get("ids") or []])
            if report and report.get("cancelled"):
                return report
            args = {**args, "ids": ids}
        elif approval:
            detail = args.get("prompt") or args.get("tool") or args.get("action") or ", ".join(map(str, args.get("ids") or []))
            blocked = await maybe_ask_run_approval(approval, str(detail))
            if blocked is not None:
                return blocked
        result = await _submit(action, args, timeout)
        images = result.pop("pngs", None)
        if images:
            result["_images"] = [{"data": data, "mime": "image/png"} for data in images]
        if report and (report["rejected"] or report["edited"]):
            result.update(report, note="the user reviewed the generations: rejected ones did not run, edited ones ran with the user's prompt")
        return result
    return handler


async def _wait_nodes(args: dict) -> dict:
    timeout = max(1, min(int(args.get("timeout_s") or WAIT_MAX_S), WAIT_MAX_S))
    return await _submit("wait_nodes", {**args, "timeout_s": timeout}, timeout + 15)


def _tool(description: str, properties: dict, required: list[str] = (), **relay) -> dict:
    return {"description": description, "inputSchema": _schema(properties, required), "relay": relay}


SPECS: dict[str, dict] = {
    "get_canvas": _tool(
        "List the open canvas: every node (id, type text/image/video/audio/script/group, name, position and size, "
        "prompt, text, model, settings, current output URL, number of outputs, running or error, group; "
        "a smart edit has no output of its own and says exported: the node its cut was exported into, or false), "
        "every link (source -> target) and the selection. "
        "A link makes the source node an input of the target: connected text is added to the prompt, "
        "connected images are references (the first is the base image for edits and the first frame for video, "
        "the second the last frame), connected videos feed smart edit, connected audio is the voice to clone. "
        "text is cut at 2000 characters; a node with text_length has more, read it with read_text. "
        "A script node with script in its entry is a storyboard: read its shots with read_script. "
        "On a large canvas, ask for the nodes you need with ids: you get those nodes, the links between them "
        "and the selected ones among them.",
        {"ids": {**_IDS, "description": "only these nodes; omit for the whole canvas"}}),
    "read_text": _tool(
        "Read the full text of a node, 6000 characters per call. "
        "Returns length (the whole text), text from offset and next_offset when more follows; "
        "call again with offset=next_offset for the next part.",
        {"id": _ID, "offset": {"type": "integer", "description": "character to start at, default 0"}}, ["id"]),
    "view_nodes": _tool(
        "See the current output of image or video nodes as pixels (videos show their first frame) so you can judge "
        "results. "
        "max_px caps the long side (default 768).",
        {"ids": _IDS, "max_px": {"type": "integer"}}, ["ids"]),
    "list_models": _tool(
        "Installed models per node type with ids and what they are good at, plus the valid settings (ratios, "
        "durations, qualities, voices, camera moves) and the film direction catalog (styles, palettes, compositions, "
        "rhythms, camera gear).", {}),
    "add_node": _tool(
        "Add a node. "
        "kind: text, image, video, audio, script, edit (smart edit cuts its connected videos and audio on a "
        "timeline; shape it with edit_timeline) or look (a look node holding film direction picks in its settings: "
        "style, palette, composition, camera, rhythm; connect it into several image, video or script nodes "
        "to give a whole sequence one look). "
        "inputs: node ids to link into it. "
        "custom hosts one of the user's custom actions: action is its id from list_actions (without it the node asks the user "
        "to pick one), params its params, prompt its main prompt; linked nodes fill its inputs by kind in order. "
        "Placement: without x/y it goes beside near (or its first input) in a tidy row or column: to the right of the "
        "source, under it when the source sits in a row, under the earlier results of the same source; with neither "
        "it goes to a free spot in view. x/y that would overlap a node are moved to the nearest free spot. "
        "Returns id and the final x, y. "
        "url: an attached file's /api/view URL from the chat, kept as the output of an image, video or audio node. "
        "Does not generate; call run_nodes.",
        {"kind": {"type": "string", "enum": ["text", "image", "video", "audio", "script", "edit", "look", "custom"]},
         "inputs": _IDS, "near": _ID, "url": _STR, **_NODE_FIELDS, **_ACTION_FIELDS},
        ["kind"]),
    "update_node": _tool(
        "Change a node's name, prompt, text, model, settings or position; on a custom node also its action and params, "
        "and params on a node whose model is a custom action (action:<id>).",
        {"id": _ID, **_NODE_FIELDS, **_ACTION_FIELDS}, ["id"]),
    "connect": _tool(
        "Link nodes: each pair makes source an input of target. remove=true unlinks instead.",
        {"links": {"type": "array", "items": _schema({"source": _ID, "target": _ID}, ["source", "target"])},
         "remove": {"type": "boolean"}},
        ["links"]),
    "delete_nodes": _tool("Delete nodes by id.", {"ids": _IDS}, ["ids"]),
    "group_nodes": _tool("Put nodes into a named group frame.", {"ids": _IDS, "name": _STR}, ["ids"]),
    "run_nodes": _tool(
        "Start generation on nodes with their current prompt, inputs, model and settings. "
        "Returns at once with results: per started node its result_node, where the output lands (the node itself; "
        "for a smart edit a NEW video node named after the edit, linked from it: the edit node keeps no output). "
        "Call wait_nodes with the same ids. A node already running is skipped and says so; "
        "never export an edit again while its export runs. "
        "When the chat generates on approval, the user first reviews each node: started lists what runs, "
        "rejected what the user turned down and edited the nodes whose prompt the user changed.",
        {"ids": _IDS}, ["ids"], approval="review"),
    "apply_tool": _tool(
        "Run a tool on an image or video node; the result goes into a new linked node, "
        "which is returned and already running (wait_nodes on it). "
        "tools: upscale {factor 2|4}, cutout, outpaint {ratio}, angles {horizontal 0-359, vertical -30..60, zoom 1-8}, "
        "relight {direction left|right|top|front|back|bottom, tone warm|cool|neutral|sunset|neon|moon}, panorama, "
        "layers {count 2-4}, vectorize (redraws the picture as an editable SVG with named groups; runs for minutes), trace (traces the color areas into SVG paths in a moment), scene {scene: multi_camera_grid_9, story_beat_grid_4, character_turnaround_3view, "
        "character_face_turnaround_3view, character_setting_sheet, scene_setting_sheet, product_setting_sheet, "
        "continuous_storyboard_grid_25, cinematic_lighting_correction, frame_prediction_plus_3s, "
        "frame_prediction_minus_5s, portrait_texture_adjustment, expression_adjustment}, "
        "video_upscale {long 1920|2560|3840}, extract_audio, mute_video, trim_video {start, duration in seconds}, "
        "separate_audio {stem vocals|instrumental|sfx|residual, "
        "sound: the sound to extract or remove for sfx|residual, "
        "a short English phrase like dog barking} (video or audio), remove_subtitles, "
        "remove_object {target: what to remove, in English, e.g. the coffee cup; "
        "add left/right/top/bottom/middle/largest/smallest to pick one of several, e.g. the figurine on the left; "
        "it must be visible in the first frame}, replace_text {from: text as it appears in the image, to: new text}, "
        "edit_video_frame and edit_video: a video edit in two calls. First edit_video_frame {instruction: the change as the user said it, "
        "target?: the part to change in English, as specific as you see it (e.g. gray blazer), point?: [x, y] fractions of the frame on the "
        "person or object that has the part (needed when the frame shows several such things), frame?: reference frame index (default 0)} "
        "on the video makes an image node "
        "of the edited reference frame; wait_nodes on it and look at it (redo the call with a better instruction if it is wrong). "
        "Then edit_video {first_frame: that image node id, instruction, the same target, point and frame, box?: [x, y, w, h] fractions of the "
        "area to change when there is no target, engine?: fast (Wan VACE, about 3 min per 2.5 s) | quality (MiniMax H3, about 8 min)} on "
        "the same video carries the edit through the clip; with neither target nor box it edits the whole clip on MiniMax H3 (about 16 min "
        "per 2.5 s). "
        "prompt adds an extra request where the tool takes one. "
        "tool may also be a custom action from list_actions (action:<id>), with its params and prompt.",
        {"id": _ID, "tool": {"type": "string", "description": "one of " + ", ".join(_TOOLS_ENUM) + ", or action:<id>"},
         "params": {"type": "object", "additionalProperties": True},
         "prompt": _STR},
        ["id", "tool"], approval="tool"),
    "create_script": _tool(
        "Create a script node from a shot list you wrote. "
        "shots: number, duration (5-15 s), plot, shot_size, camera, lighting, emotion, dialogue, audio, "
        "characters, scenes and props (ids of every character, scene and prop the shot shows), "
        "image_prompt (English, first frame), video_prompt (English, motion and camera). "
        "characters, scenes and props: id, name, description. "
        "aspect_ratio sets the frame of every shot image and video (default 16:9). "
        "Then use script_action. read_script reads the shots back in these fields.",
        {"title": _STR, "style": _STR,
         "aspect_ratio": {"type": "string", "enum": ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]},
         "characters": {"type": "array", "items": {"type": "object"}},
         "scenes": {"type": "array", "items": {"type": "object"}},
         "props": {"type": "array", "items": {"type": "object"}},
         "shots": {"type": "array", "items": {"type": "object"}}, "x": _NUM, "y": _NUM},
        ["shots"]),
    "script_action": _tool(
        "Batch actions on a script node: prepare_assets makes and runs a reference image per character, scene and prop; "
        "generate_shots makes and runs one image per shot (its characters, scenes and props linked as references, waits for assets first); "
        "generate_videos makes one video per shot: a shot whose image is finished or rendering starts from that image, "
        "any other shot uses its asset images as references, so run it after generate_shots; "
        "generate_voiceovers speaks each shot's dialogue with Kokoro. "
        "Without shots, generate_shots and generate_videos make only the shots that have none yet; "
        "with shots (shot numbers or keys) they make or redo exactly those. "
        "Returns the new node ids.",
        {"id": _ID, "action": {"type": "string", "enum": ["prepare_assets", "generate_shots", "generate_videos", "generate_voiceovers"]},
         "shots": {"type": "array", "items": _STR, "description": "shot numbers or keys, e.g. [\"1\", \"3\"]"}},
        ["id", "action"], approval="batch"),
    "read_screenplay": _tool(
        "Read a screenplay script node. "
        "Without section it lists the sections in order (name, kind outline, character, location, prop or episode, "
        "length, unreviewed when the user has not reviewed your change yet); "
        "with section it returns that section's full text. "
        "Use it instead of get_canvas, which cuts text at 2000 characters. "
        "A storyboard script node with a shot table is read with read_script.",
        {"id": _ID, "section": {"type": "string", "description": "section name exactly as listed"}}, ["id"]),
    "read_script": _tool(
        "Read a storyboard script node (one with a shot table, such as one made by create_script). "
        "Without shots it returns title, style, aspect_ratio, characters, scenes and props (id, name, description) "
        "and the shot list (number, key, duration, plot); "
        "with shots it returns those shots in full, in the fields create_script takes. "
        "List first, then read the shots you need. "
        "A Markdown screenplay script node is read with read_screenplay.",
        {"id": _ID, "shots": {"type": "array", "items": _STR, "description": "shot numbers or keys, e.g. [\"1\", \"3\"]"}}, ["id"]),
    "write_screenplay": _tool(
        "Add or replace one \"# \" section of a screenplay script node: Outline, Characters, Locations, "
        "Props or one episode, named in the screenplay's language like its other sections. "
        "text is the section body without its \"# \" heading (## and deeper headings are fine). "
        "A new section goes in the canonical order (Outline, Characters, Locations, Props, "
        "then episodes in the order you add them), or right after the section named in after. "
        "The user reviews your change like any rewrite. "
        "Write only the sections that change: never rewrite, "
        "reorder or restate a section you were not asked to change, "
        "and never use update_node text on a screenplay except to replace the whole document on the user's request.",
        {"id": _ID, "section": _STR, "text": _STR,
         "after": {"type": "string", "description": "for a new section: the existing section to put it after"}},
        ["id", "section", "text"]),
    "get_timeline": _tool(
        "Read a smart edit node: its connected video and audio sources (id, name, duration in seconds, "
        "size) and its timeline (main track clips in order with source, in, out, start and end on the timeline, speed, "
        "volume_db, muted, transition and picture-in-picture scale/x/y/mask; overlays on tracks above the main track; "
        "audio clips with their track and the clip they were detached from; "
        "subtitles and texts with start, end, track, style and animation). "
        "total_duration is the length of the exported file in seconds: main track clips play back to back and a "
        "transition is blended across the cut without shortening it (three 5 s clips with two 0.5 s dissolves export "
        "as 15 s).",
        {"id": _ID}, ["id"]),
    "edit_timeline": _tool(
        "Replace the timeline of a smart edit node. "
        "clips: main track in order, each {source: video node id, in, out: seconds inside that source, "
        "speed (optional, 0.25-4), transition (optional, into this clip: {type fade|fadeblack|fadewhite, "
        "duration 0.2-2}, ignored on the first clip), volume_db, muted (mute its own sound), scale, x, "
        "y (pixels at 1080p), mask circle}; the same source may appear several times. "
        "overlays: picture-in-picture clips {source, start, in, out, track (1 = just above the main track), speed, "
        "volume_db, muted, scale, x, y, mask}. "
        "audio: {source: audio or video node id, start on the timeline, in, out, volume_db (-60..20), track, "
        "video_clip or overlay_clip (index of the clip it was detached from)}. "
        "subtitles and texts: {start, end, text, track, style, animation {type, duration}}; "
        "texts may set y (0-100, percent from the top). "
        "overlays, audio, subtitles and texts that are left out keep their current content. "
        "Sources are linked to the node automatically. "
        "Use view_nodes on the sources first to pick good moments. "
        "Export the final cut with run_nodes on the edit node only when the user asks for it.",
        {"id": _ID,
         "clips": {"type": "array", "items": {"type": "object"}},
         "overlays": {"type": "array", "items": {"type": "object"}},
         "audio": {"type": "array", "items": {"type": "object"}},
         "subtitles": {"type": "array", "items": {"type": "object"}},
         "texts": {"type": "array", "items": {"type": "object"}}},
        ["id", "clips"]),
    "add_subtitles": _tool(
        "Add subtitles to a smart edit node's timeline without touching its clips: subtitles {start, "
        "end in seconds on the timeline, text, style (optional), animation (optional {type, duration})}. "
        "They join the existing subtitles unless replace=true.",
        {"id": _ID, "subtitles": {"type": "array", "items": {"type": "object"}}, "replace": {"type": "boolean"}},
        ["id", "subtitles"]),
    "add_transition": _tool(
        "Set the transition into one main track clip of a smart edit node: clip is its index in get_timeline clips (1 "
        "or more; the first clip has none), type fade|fadeblack|fadewhite|dissolve or none to remove it, "
        "duration 0.2-2 seconds.",
        {"id": _ID, "clip": {"type": "integer"}, "type": {"type": "string", "enum": ["fade", "fadeblack", "fadewhite", "dissolve", "none"]},
         "duration": _NUM},
        ["id", "clip", "type"]),
    "assemble_cut": _tool(
        "Assemble a final cut in one step: a smart edit node with the shot videos in order on the main track. "
        "script: a script node id; its shots' finished videos go in shot order, with their voice-overs under them "
        "(voiceovers=false leaves them out) and shots without a video listed in missing. "
        "Or ids: video node ids in the order you want. "
        "transition: optional {type fade|fadeblack|fadewhite|dissolve, duration 0.2-2} between shots; "
        "music: an audio node id laid under the whole cut; name names the edit node. "
        "Returns the edit node id and duration; refine it with edit_timeline, add_subtitles or add_transition, "
        "and export with run_nodes on that id when the user wants the file. Trim a source first with apply_tool "
        "trim_video when only part of it belongs in the cut.",
        {"script": _ID, "ids": _IDS, "name": _STR, "music": _ID, "voiceovers": {"type": "boolean"},
         "transition": _schema({"type": {"type": "string", "enum": ["fade", "fadeblack", "fadewhite", "dissolve"]},
                                "duration": _NUM}, ["type"])},
        timeout=120.0),
    "director_apply": _tool(
        "Build or edit a 3D director scene by running commands in order (characters, props, cameras, environment, "
        "animation) and optionally capture stills or record the animation onto the canvas. "
        "target_node: the director node to edit; omit it to create a new director node with a new scene. "
        "Editing a scene that has content needs base_revision = the current_revision returned by the last call (or by "
        "a revision_required error); never rebuild a scene to avoid this. "
        "Commands (op required): add_character {ref, body, at, facing, pose, sit_on, scale, "
        "color}: ref is your short name (letters, digits, _ or -, Chinese allowed, "
        "no spaces) used to refer to it later; body mannequin|female|muscular|slim|teen|child|broad|chibi|wolf; "
        "pose stand|tpose|walk|run|sit|crouch|one_knee|two_knees|hands_hips|lean|bow|think|fight|kick|throw|push|wave|stretch|arms_crossed|phone; facing camera|away|left|right. "
        "sit_on: a chair, sofa or bench ref (instead of at and facing) seats the character on it facing its front, in the sit pose; "
        "use it for every seated character. "
        "add_prop {ref, asset, at, rotation_deg, scale, color, "
        "image_ref}: asset cube|sphere|cylinder|chair|sofa|square_table|round_table|wall_2m|wall_3m|column|staircase|tree|rock|bush|car|bicycle|street_lamp|bench|trash_can|arrow_marker|area_marker|image_board (image_board needs image_ref, an image node id). "
        "add_camera {ref, shot_size closeup|close|medium|full|long, angle level|bird_eye|worm_eye|over_shoulder, "
        "side front|left|right|back, look_at ref, fov 20-90}. "
        "add_empty_object {ref, at}. "
        "add_group {ref, members: 2+ refs}. "
        "update {ref, fields to change}. "
        "remove {ref} (not the main camera). "
        "set_environment {sky_color #rrggbb, panorama_ref image node id}. "
        "set_duration {seconds 1-15}. "
        "animate_character {ref, keyframes: [{at_sec, at?, facing?, pose?}], walk_cycle?, path? line|ring|rectangle}. "
        "animate_camera {ref, keyframes: [{at_sec, shot_size?, angle?, look_at?, fov?}] or moves: [{from_sec, to_sec, "
        "preset orbit|half_arc|push_in|pull_out|pedestal_up|truck_right|spiral_up, follow?: character ref}]}. "
        "read {}: returns scene_summary. "
        "Output commands go last: capture {ref? camera, views current|4|12, "
        "aspect_ratio 1:1|3:4|4:3|9:16|16:9|21:9} adds image nodes; "
        "record {aspect_ratio, resolution 720p|1080p, "
        "continue_from? video node id} renders the timeline to an MP4 video node. "
        "at is a stage position {x, z}: x in [-1, 1] left to right, z in [0, 1] near to far from the camera. "
        "scale in (0, 10], color #rrggbb. "
        "Errors come back with a message and failed_command_index; fix that command and retry.",
        {"commands": {"type": "array", "items": {"type": "object"}, "description": "commands run in order"},
         "base_revision": _STR,
         "target_node": {"type": "string", "description": "director node id; omit to create a new director node"}},
        ["commands"], timeout=180.0),
    "director_code": _tool(
        "Read or write the Code panel script of a 3D director node: JavaScript run in the open director as the body of "
        "function(director, THREE). "
        "director has scene, root, camera, renderer, group (a THREE.Group cleared on every reset; "
        "add effect objects there), composition() (the current scene document), find(name) (the scene object of a "
        "character, prop, camera or empty by the name shown in the scene list, e.g. 角色A or 机位1, or by id), names() "
        "(those names with their ids) and onFrame(fn(dt seconds)). Scene objects themselves carry model names, not these. "
        "Return a cleanup function if the code adds listeners. "
        "Omit code to read the saved code. "
        "Writing saves it and runs it right away when the user has trusted this project in the Code panel; "
        "otherwise it returns status storedUntrusted and runs after the user authorizes it. "
        "status error comes with the runtime error message: fix the code and write it again.",
        {"target_node": _ID, "code": _STR}, ["target_node"]),
    "analyze_video": _tool(
        "Analyze a video node: detects its shot cuts and returns duration, size, "
        "every shot's start and end in seconds and a contact sheet image with the middle frame of each shot, "
        "numbered in order. "
        "Use it to study a reference video before remaking it or to pick in and out points for edit_timeline.",
        {"id": _ID}, ["id"], timeout=180.0),
    "extract_frames": _tool(
        "Extract still frames of a video node into new image nodes linked from it, "
        "e.g. the last frame to continue a shot or the first and last frames as references. "
        "times: seconds inside the video; without times it extracts the first and the last frame. "
        "Returns the new image node ids.",
        {"id": _ID, "times": {"type": "array", "items": _NUM}}, ["id"], timeout=120.0),
    "focus": _tool("Show nodes to the user: select them and zoom to them.", {"ids": _IDS}, ["ids"]),
    "subjects": _tool(
        "The user's subject library of characters, scenes and props shared by all canvases, plus the built-in cast "
        "(marked builtin and read_only: place them, never change them). "
        "action list; place puts subject id on the canvas as an image node (linked into target when given) and returns "
        "the node id; save stores image node id as a subject with name, kind (character, scene, prop) and description. "
        "Use library characters as references to keep them consistent.",
        {"action": {"type": "string", "enum": ["list", "place", "save"]}, "id": _STR, "target": _ID,
         "name": _STR, "kind": {"type": "string", "enum": ["character", "scene", "prop"]}, "description": _STR},
        ["action"]),
    "custom_workflow": _tool(
        "Connect the user's own ComfyUI workflow to a ComfyReel feature (text to image, image edit, cutout, upscale, "
        "erase, angles, outpaint, layers, vectorize, video, removeObject, removeSubtitles, music, speech, sfx...). action rules: "
        "how to mark the nodes, read it first. list: each feature's markers, its uploaded files and, for generation "
        "features, their model ids, plus tools: the workflow every tool runs now and the cases that fall back to the "
        "built-in one. check: validate workflow "
        "(API-format JSON object) or file for a feature and report what to fix. install: save workflow as name for "
        "feature (refused while check has errors). Generation features (image, video, audio) list every uploaded "
        "workflow as an extra model custom:<feature>:<name> in list_models; set a node's model to it with update_node. "
        "Installing a tool feature (cutout, upscale, erase, angles, outpaint, layers, vectorize, videoUpscale, "
        "removeObject, removeSubtitles, applyEdit) makes its tool run it in place of the built-in workflow. assign: give "
        "tool (an id from list tools) one of its feature's files, or file \"\" for the built-in one; tools built on "
        "generate, edit or animate (inpaint, relight, panorama, scene, character studio, subject views, title cards...) "
        "run their built-in workflow until assigned one, and fall back to it when the file lacks a marker they need. "
        "There is no delete; the user deletes workflows in the Custom workflows dialog.",
        {"action": {"type": "string", "enum": ["rules", "list", "check", "install", "assign"]},
         "feature": _STR, "tool": _STR, "workflow": {"type": "object"}, "file": _STR, "name": _STR},
        ["action"]),
}

SPECS.update({name: _tool(description, properties, required, **relay) for name, (description, properties, required, relay) in ACTION_TOOLS.items()})

TOOLS: dict[str, dict] = {
    name: {"description": spec["description"], "inputSchema": spec["inputSchema"],
           "handler": _relay(name, **spec["relay"])}
    for name, spec in SPECS.items()
}
TOOLS["wait_nodes"] = {
    "description": (
        "Wait until nodes finish generating. "
        "Returns each node's status (done, error, idle) with its output URLs, "
        "for a smart edit: exporting (with result_node), done with result_node and output (the exported file "
        "in that new video node), or idle with exported false when it has not been exported; "
        "or status running when timeout_s (max 170) passed first; then call it again."),
    "inputSchema": _schema({"ids": _IDS, "timeout_s": {"type": "integer"}}, ["ids"]),
    "handler": _wait_nodes,
}
