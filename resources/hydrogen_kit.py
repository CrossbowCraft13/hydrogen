"""Helpers for animating in Blender, for scripts run by Hydrogen's `blender` tool.

    import hydrogen_kit as hk
    hk.setup(seconds=8)                       # clean scene, right frame size, GPU when present
    hk.world('#0b1020', '#1b2a4a')
    box = hk.add('cube', at=(0, 0, 1), color='#4f8cff', bevel=.08)
    hk.key(box, 'location', {0: (0, 0, 6), .8: (0, 0, 1)}, ease='bounce')
    hk.title('Why cubes?', at=(0, 0, 3))
    hk.camera(at=(0, -9, 3), look=(0, 0, 1.5), to=(3, -8, 3.4))
    hk.lights()
    hk.render('clips/intro.mp4')

Everything here is a shortcut. Plain bpy works alongside it, and is expected for anything special.
Works with Blender 4.0 and newer.
"""
import math
import os
import random
import tempfile
import time
import wave

import bpy
import numpy as np
from mathutils import Vector

SHORT = os.environ.get('HYDROGEN_FORMAT') == 'short'
GPU = os.environ.get('HYDROGEN_GPU', '1') == '1'
GEAR = os.environ.get('HYDROGEN_GEAR')
SIZE = (1080, 1920) if SHORT else (1920, 1080)
FPS = 30


# Scene -----------------------------------------------------------------------

def setup(seconds, fps=FPS, engine='auto', samples=48, scale=1.0):
    """Empties the scene and sets frame size, length and renderer.

    engine: 'auto' uses Eevee when there is a graphics card and Cycles when there is not.
            'cycles' for realistic light, 'eevee' for speed.
    scale:  .5 renders at half size. Use it for tests.
    """
    global FPS
    FPS = fps
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for data in (bpy.data.meshes, bpy.data.materials, bpy.data.curves, bpy.data.lights, bpy.data.cameras):
        for block in list(data):
            data.remove(block)
    s = bpy.context.scene
    s.render.resolution_x, s.render.resolution_y = SIZE
    s.render.resolution_percentage = int(100 * scale)
    s.render.fps = fps
    s.frame_start = 1
    s.frame_end = max(1, round(seconds * fps))
    device = _gpu() if GPU else None
    if engine == 'auto':
        engine = 'eevee' if device else 'cycles'
    if engine == 'eevee':
        names = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
        # Blender 4.2 to 4.5 call it EEVEE_NEXT. The list is not always complete, so just try.
        for name in ['BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE'] + names:
            try:
                s.render.engine = name
                break
            except TypeError:
                continue
        if hasattr(s.eevee, 'taa_render_samples'):
            s.eevee.taa_render_samples = samples
    else:
        s.render.engine = 'CYCLES'
        s.cycles.samples = samples
        s.cycles.use_adaptive_sampling = True
        try:
            import _cycles
            s.cycles.use_denoising = bool(getattr(_cycles, 'with_openimagedenoise', True))
        except ImportError:
            s.cycles.use_denoising = False
        s.cycles.max_bounces = 6
        s.cycles.device = 'GPU' if device else 'CPU'
        s.render.use_persistent_data = True
    look('AgX', 'Medium High Contrast')
    print('hydrogen_kit: %s on %s, %dx%d, %d frames' % (s.render.engine, device or 'CPU', *SIZE, s.frame_end))
    return s


def _gpu():
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
    except KeyError:
        return None
    for kind in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
        except Exception:
            continue
        found = [d for d in prefs.devices if d.type == kind]
        if found:
            for d in prefs.devices:
                d.use = d.type == kind
            return '%s (%s)' % (found[0].name, kind)
    try:
        prefs.compute_device_type = 'NONE'
    except TypeError:
        pass
    return None


def look(transform='AgX', contrast=None):
    """Colour handling. 'Standard' keeps flat graphic colours exact, 'AgX' suits lit 3D scenes."""
    v = bpy.context.scene.view_settings
    try:
        v.view_transform = transform
    except TypeError:
        v.view_transform = 'Standard'
        return
    for name in ('%s - %s' % (transform, contrast), contrast, 'None'):
        try:
            v.look = name
            break
        except TypeError:
            continue


def rgb(color):
    """'#4f8cff' or (r, g, b) in 0..1, to the linear RGBA that Blender uses."""
    if isinstance(color, str):
        c = color.lstrip('#')
        color = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in color[:3]]
    return (*lin, 1.0)


def world(bottom, top=None, strength=1.0):
    """Background: one colour, or a vertical gradient."""
    w = bpy.context.scene.world or bpy.data.worlds.new('World')
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    bg.inputs['Strength'].default_value = strength
    nt.links.new(bg.outputs[0], out.inputs[0])
    if top is None:
        bg.inputs['Color'].default_value = rgb(bottom)
        return w
    coord = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = rgb(bottom)
    ramp.color_ramp.elements[1].color = rgb(top)
    nt.links.new(coord.outputs['Window'], sep.inputs[0])
    nt.links.new(sep.outputs['Y'], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], bg.inputs['Color'])
    return w


# Objects ---------------------------------------------------------------------

def material(color, roughness=.45, metallic=0.0, glow=0.0, name='Material'):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = rgb(color)
    b.inputs['Roughness'].default_value = roughness
    b.inputs['Metallic'].default_value = metallic
    if glow:
        b.inputs['Emission Color'].default_value = rgb(color)
        b.inputs['Emission Strength'].default_value = glow
    return m


def add(kind, at=(0, 0, 0), size=1.0, color='#cccccc', rot=(0, 0, 0), bevel=0.0, smooth=True, mat=None, name=None, **kw):
    """kind: cube, sphere, cylinder, cone, torus, plane, ico, monkey. size: number or (x, y, z)."""
    op = {'cube': 'cube', 'sphere': 'uv_sphere', 'cylinder': 'cylinder', 'cone': 'cone', 'torus': 'torus', 'plane': 'plane', 'ico': 'ico_sphere', 'monkey': 'monkey'}[kind]
    getattr(bpy.ops.mesh, 'primitive_%s_add' % op)(location=at, rotation=[math.radians(r) for r in rot], **kw)
    o = bpy.context.object
    o.scale = (size,) * 3 if isinstance(size, (int, float)) else size
    if name:
        o.name = name
    if bevel:
        mod = o.modifiers.new('Bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 4
    if smooth and (kind != 'cube' or bevel):
        for p in o.data.polygons:
            p.use_smooth = True
    o.data.materials.append(mat or material(color))
    return o


def title(text, at=(0, 0, 0), size=1.0, color='#ffffff', depth=.04, glow=.6, font=None, align='CENTER', face_camera=True):
    """3D text standing upright and facing -Y. font: path to a .ttf or .otf inside the project."""
    c = bpy.data.curves.new('Title', 'FONT')
    c.body = text
    c.size = size
    c.extrude = depth
    c.bevel_depth = min(depth / 4, .01)
    c.align_x = align
    c.align_y = 'CENTER'
    if font:
        c.font = bpy.data.fonts.load(os.path.abspath(font))
    o = bpy.data.objects.new('Title', c)
    o.location = at
    if face_camera:
        o.rotation_euler = (math.pi / 2, 0, 0)
    o.data.materials.append(material(color, glow=glow))
    bpy.context.collection.objects.link(o)
    return o


def picture(path, at=(0, 0, 0), width=4.0, glow=1.0):
    """An image or PNG with transparency on an upright card."""
    img = bpy.data.images.load(os.path.abspath(path))
    bpy.ops.mesh.primitive_plane_add(size=1, location=at, rotation=(math.pi / 2, 0, 0))
    o = bpy.context.object
    o.scale = (width, width * img.size[1] / max(img.size[0], 1), 1)
    m = bpy.data.materials.new('Picture')
    m.use_nodes = True
    nt = m.node_tree
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    t = nt.nodes.new('ShaderNodeTexImage')
    t.image = img
    b.inputs['Base Color'].default_value = (0, 0, 0, 1)
    nt.links.new(t.outputs['Color'], b.inputs['Emission Color'])
    b.inputs['Emission Strength'].default_value = glow
    nt.links.new(t.outputs['Alpha'], b.inputs['Alpha'])
    if hasattr(m, 'blend_method'):
        m.blend_method = 'BLEND'
    o.data.materials.append(m)
    return o


def pixels(path):
    """A picture as a numpy array of height x width x 4 values from 0 to 1, top row first.

    Measure colours with this. Reading image.pixels value by value takes half an hour for one picture.
    """
    img = bpy.data.images.load(os.path.abspath(path))
    w, h = img.size
    data = np.empty(w * h * img.channels, np.float32)
    img.pixels.foreach_get(data)
    data = data.reshape(h, w, img.channels)[::-1].copy()
    bpy.data.images.remove(img)
    return data


def lights(key=900, fill=250, rim=600, warm='#ffe2c0', cool='#9dc4ff', around=(0, 0, 1)):
    """A three-point set of soft area lights aimed at a spot."""
    for name, pos, power, color, size in (('Key', (5, -6, 6), key, warm, 4), ('Fill', (-7, -5, 3), fill, cool, 6), ('Rim', (-2, 7, 6), rim, cool, 3)):
        d = bpy.data.lights.new(name, 'AREA')
        d.energy, d.size, d.color = power, size, rgb(color)[:3]
        o = bpy.data.objects.new(name, d)
        o.location = Vector(around) + Vector(pos)
        o.rotation_euler = (Vector(around) - o.location).to_track_quat('-Z', 'Y').to_euler()
        bpy.context.collection.objects.link(o)


# Motion ----------------------------------------------------------------------

EASES = {
    'smooth': ('BEZIER', 'AUTO'), 'linear': ('LINEAR', 'AUTO'), 'out': ('CUBIC', 'EASE_OUT'), 'in': ('CUBIC', 'EASE_IN'),
    'back': ('BACK', 'EASE_OUT'), 'bounce': ('BOUNCE', 'EASE_OUT'), 'elastic': ('ELASTIC', 'EASE_OUT'), 'hold': ('CONSTANT', 'AUTO'),
}


def curves(obj):
    """Every animation curve on an object. Blender 4.4 and newer keep them in layered actions."""
    ad = obj.animation_data
    if not ad or not ad.action:
        return []
    if getattr(ad.action, 'layers', None):
        return [c for layer in ad.action.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]
    return list(ad.action.fcurves)


def key(obj, prop, frames, ease='smooth'):
    """Animates a property. frames maps seconds to values: key(box, 'location', {0: (0,0,5), 1: (0,0,0)}).

    Works on objects, materials' node inputs, lights and cameras. ease: smooth, linear, out, in, back,
    bounce, elastic, hold.
    """
    owner = obj.id_data if obj.id_data is not obj else obj
    for t, value in sorted(frames.items()):
        setattr(obj, prop, value)
        obj.keyframe_insert(prop, frame=1 + t * FPS)
    mode, direction = EASES[ease]
    path = prop if owner is obj else obj.path_from_id(prop)
    for c in curves(owner):
        if c.data_path == path:
            for k in c.keyframe_points:
                k.interpolation, k.easing = mode, direction


def appear(obj, at, seconds=.5, ease='back'):
    """Pops an object in at a moment, hidden before it."""
    full = tuple(obj.scale)
    key(obj, 'scale', {0: (0, 0, 0), at: (0, 0, 0), at + seconds: full} if at > 0 else {0: (0, 0, 0), seconds: full}, ease)


def vanish(obj, at, seconds=.35):
    key(obj, 'scale', {at: tuple(obj.scale), at + seconds: (0, 0, 0)}, 'in')


def wiggle(obj, amount=.05, speed=.6, seed=None):
    """Small endless movement, so nothing on screen is ever quite still."""
    rnd = random.Random(seed if seed is not None else obj.name)
    if not curves(obj) or not any(c.data_path == 'location' for c in curves(obj)):
        obj.keyframe_insert('location', frame=1)
    for c in curves(obj):
        if c.data_path == 'location':
            n = c.modifiers.new('NOISE')
            n.strength = amount * 2
            n.scale = FPS / max(speed, .01)
            n.phase = rnd.uniform(0, 1000)


def camera(at, look=(0, 0, 0), to=None, look_to=None, lens=40, seconds=None, ease='smooth', blur=None):
    """The camera, aimed at a spot, optionally moving to another over the scene. blur: f-stop, such as 2.8."""
    s = bpy.context.scene
    cam = bpy.data.cameras.new('Camera')
    cam.lens = lens
    o = bpy.data.objects.new('Camera', cam)
    aim = bpy.data.objects.new('Aim', None)
    for x in (o, aim):
        bpy.context.collection.objects.link(x)
    o.location, aim.location = at, look
    track = o.constraints.new('TRACK_TO')
    track.target, track.track_axis, track.up_axis = aim, 'TRACK_NEGATIVE_Z', 'UP_Y'
    end = seconds or s.frame_end / FPS
    if to:
        key(o, 'location', {0: at, end: to}, ease)
    if look_to:
        key(aim, 'location', {0: look, end: look_to}, ease)
    if blur:
        cam.dof.use_dof = True
        cam.dof.focus_object = aim
        cam.dof.aperture_fstop = blur
    s.camera = o
    return o


# Output ----------------------------------------------------------------------

def still(path, at=0.0):
    """Renders one frame to a PNG or JPG. Do this and look at it before rendering a whole scene."""
    s = bpy.context.scene
    _folder(path)
    _format(s, 'JPEG' if path.lower().endswith(('jpg', 'jpeg')) else 'PNG')
    s.frame_set(1 + round(at * FPS))
    s.render.filepath = os.path.abspath(path)
    bpy.ops.render.render(write_still=True)


def render(path):
    """Renders the whole scene to an .mp4 (no sound). Join clips and add sound with ffmpeg."""
    s = bpy.context.scene
    _folder(path)
    _format(s, 'FFMPEG')
    f = s.render.ffmpeg
    f.format, f.codec = 'MPEG4', 'H264'
    f.constant_rate_factor, f.ffmpeg_preset = 'HIGH', 'GOOD'
    s.render.filepath = os.path.abspath(path)
    turn = _turn()
    _say('rendering %d frames' % len(range(s.frame_start, s.frame_end + 1, s.frame_step)))
    try:
        bpy.ops.render.render(animation=True)
    finally:
        if turn:
            turn.close()


_told = 0.0


def _say(what, every=0):
    """Tells Hydrogen what is going on, at most once in so many seconds. A Blender that says nothing for long is taken for stuck."""
    global _told
    if time.time() - _told >= every:
        _told = time.time()
        print('hydrogen_kit: ' + what, flush=True)


def _turn():
    """Waits until this computer has room for one more whole scene. Stills never wait.

    Each place is a locked file. The system unlocks it when Blender ends, however it ends.
    """
    places = int(os.environ.get('HYDROGEN_RENDERS', '0'))
    if not places:
        return None
    folder = os.path.join(tempfile.gettempdir(), 'hydrogen-renders')
    os.makedirs(folder, exist_ok=True)
    end = time.time() + 60 * float(os.environ.get('HYDROGEN_TURN_MINUTES', '45'))
    said = False
    while time.time() < end:
        for n in range(1 if _low() else places):
            try:
                f = open(os.path.join(folder, '%d.lock' % n), 'a+b')
            except OSError:
                continue
            try:
                f.seek(0)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return f
            except OSError:
                f.close()
        _say('waiting for a turn to render', 60 if said else 0)
        said = True
        time.sleep(.5)
    return None


def _low():
    """Whether Hydrogen holds back right now, because the owner uses another app."""
    if not GEAR:
        return False
    try:
        with open(GEAR) as f:
            return f.read().strip() == 'low'
    except OSError:
        return False


_began = 0.0


#: The longest rest. A frame during which the computer slept would otherwise be followed by hours of it.
LONGEST_REST = 300


@bpy.app.handlers.persistent
def _render_begins(*_):
    _say('rendering')


@bpy.app.handlers.persistent
def _render_ends(*_):
    _say('rendered')


@bpy.app.handlers.persistent
def _frame_begins(*_):
    global _began
    _began = time.time()


@bpy.app.handlers.persistent
def _frame_ends(*_):
    """Rests twice as long as the frame took. The graphics card has no processors that could be left free, only time."""
    end = time.time() + min(LONGEST_REST, 2 * (time.time() - _began))
    while time.time() < end and _low():
        _say('resting', 60)
        time.sleep(.2)


bpy.app.handlers.render_init.append(_render_begins)
bpy.app.handlers.render_complete.append(_render_ends)
bpy.app.handlers.render_cancel.append(_render_ends)
if GPU and GEAR:
    bpy.app.handlers.render_pre.append(_frame_begins)
    bpy.app.handlers.render_post.append(_frame_ends)


# Things to use again ---------------------------------------------------------

def keep(name, objects, about):
    """Saves objects, with their materials, animation and pictures, to keep/<name>/ for the channel's next videos.

    objects: a list of objects, or a collection. Children come along.
    about:   one sentence that says what it is, its size, and which way it faces.
    """
    _save('keep', name, objects, about)


def share(name, objects, about):
    """The same, to models/<name>/ for the others who work on this video. They bring it in with use(name)."""
    _save('models', name, objects, about)


def _save(place, name, objects, about):
    root = objects.name if hasattr(objects, 'all_objects') else None
    wanted = list(objects.all_objects) if root else list(objects)
    for o in list(wanted):
        wanted += [c for c in o.children_recursive if c not in wanted]
    path = os.path.join(place, name, name + '.blend')
    _folder(path)
    box = bpy.data.collections.new(name)
    for o in wanted:
        box.objects.link(o)
    for image in bpy.data.images:
        if image.source == 'FILE' and not image.packed_file and image.has_data:
            try:
                image.pack()
            except RuntimeError:
                pass
    bpy.data.libraries.write(os.path.abspath(path), {box}, fake_user=True, compress=True)
    bpy.data.collections.remove(box)
    with open(os.path.join(place, name, 'about.txt'), 'w', encoding='utf-8') as f:
        f.write(about)
    print('hydrogen_kit: saved', path)


def use(name, at=(0, 0, 0), size=1.0, rot=(0, 0, 0)):
    """Brings something from models/<name>/ or kept/<name>/ into the scene. Returns an empty that moves the whole thing; its parts are its children."""
    folder = next((f for f in (os.path.join('models', name), os.path.join('kept', name)) if os.path.isdir(f)), os.path.join('kept', name))
    files = sorted(f for f in os.listdir(folder) if f.endswith('.blend'))
    if not files:
        raise FileNotFoundError(folder + ' has no .blend file. Look inside for scripts or sounds.')
    with bpy.data.libraries.load(os.path.abspath(os.path.join(folder, files[0])), link=False) as (src, dst):
        dst.collections = list(src.collections)
        if not src.collections:
            dst.objects = list(src.objects)
    objects = [o for c in dst.collections for o in c.all_objects] or [o for o in dst.objects if o]
    handle = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(handle)
    for o in dict.fromkeys(objects):
        if o.name not in bpy.context.scene.collection.all_objects:
            bpy.context.scene.collection.objects.link(o)
        if o.parent is None:
            o.parent = handle
    handle.location, handle.scale = at, (size, size, size)
    handle.rotation_euler = rot
    return handle


def _format(scene, kind):
    im = scene.render.image_settings
    if hasattr(im, 'media_type'):  # Blender 5 splits pictures and video.
        im.media_type = 'VIDEO' if kind == 'FFMPEG' else 'IMAGE'
    im.file_format = kind


def _folder(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)


# Sound -----------------------------------------------------------------------

RATE = 48000


def note(name):
    """'A4' to 440.0"""
    steps = {'C': -9, 'D': -7, 'E': -5, 'F': -4, 'G': -2, 'A': 0, 'B': 2}
    n = steps[name[0]] + name.count('#') - name[1:].count('b')
    return 440 * 2 ** ((n + 12 * (int(name[-1]) - 4)) / 12)


def tone(freq, seconds, kind='sine', attack=.01, release=.2, vibrato=0.0):
    t = np.arange(int(seconds * RATE)) / RATE
    phase = 2 * np.pi * freq * t + vibrato * np.sin(2 * np.pi * 5 * t)
    w = {'sine': np.sin(phase), 'triangle': 2 / np.pi * np.arcsin(np.sin(phase)),
         'soft': np.sin(phase) + .35 * np.sin(2 * phase) + .15 * np.sin(3 * phase),
         'saw': 2 * ((phase / (2 * np.pi)) % 1) - 1}[kind]
    env = np.minimum(1, t / max(attack, 1e-4)) * np.minimum(1, (seconds - t) / max(release, 1e-4))
    return w * np.clip(env, 0, 1)


def hit(kind):
    """kick, snare, hat, whoosh, pop, or riser."""
    r = np.random.default_rng(7)
    def ts(s): return np.arange(int(s * RATE)) / RATE
    if kind == 'kick':
        t = ts(.35)
        return np.sin(2 * np.pi * (45 * t + 22 * (1 - np.exp(-t * 28)))) * np.exp(-t * 11)
    if kind == 'snare':
        t = ts(.22)
        return (r.normal(0, .5, t.size) + .5 * np.sin(2 * np.pi * 190 * t)) * np.exp(-t * 22)
    if kind == 'hat':
        t = ts(.07)
        return np.diff(r.normal(0, .4, t.size + 1)) * np.exp(-t * 70)
    if kind == 'pop':
        t = ts(.12)
        return np.sin(2 * np.pi * (300 * t + 2600 * t ** 2)) * np.exp(-t * 32)
    seconds = 1.6 if kind == 'riser' else .6
    t = ts(seconds)
    n = r.normal(0, 1, t.size)
    x = np.cumsum(n - np.convolve(n, np.ones(64) / 64, 'same')) * .05
    shape = (t / seconds) ** 2 if kind == 'riser' else np.sin(np.pi * t / seconds) ** 2
    return x / (np.abs(x).max() + 1e-9) * shape


class Track:
    """A stereo sound canvas: t = Track(30); t.put(hit('pop'), 2.5, .6); t.save('audio/fx.wav')"""

    def __init__(self, seconds):
        self.data = np.zeros((int(seconds * RATE), 2))

    def put(self, sound, at, volume=1.0, pan=0.0):
        i = int(at * RATE)
        n = min(len(sound), len(self.data) - i)
        if n > 0 and i >= 0:
            self.data[i:i + n, 0] += sound[:n] * volume * min(1, 1 - pan)
            self.data[i:i + n, 1] += sound[:n] * volume * min(1, 1 + pan)

    def echo(self, delay=.28, amount=.3, times=4):
        d = int(delay * RATE)
        out = self.data.copy()
        for k in range(1, times + 1):
            if d * k < len(out):
                out[d * k:] += self.data[:-d * k, ::(-1 if k % 2 else 1)] * amount ** k
        self.data = out

    def save(self, path, peak=.8):
        _folder(path)
        x = self.data / max(np.abs(self.data).max(), 1e-9) * peak
        with wave.open(os.path.abspath(path), 'wb') as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes((x * 32767).astype('<i2').tobytes())


def music(path, seconds, bpm=96, chords=(('A3', 'C4', 'E4'), ('F3', 'A3', 'C4'), ('C4', 'E4', 'G4'), ('G3', 'B3', 'D4')), drums=True, seed=1):
    """An original background bed: pads, bass, a picked melody and optional drums. Vary bpm, chords and seed."""
    rnd = random.Random(seed)
    beat = 60 / bpm
    t = Track(seconds)
    at, bar = 0.0, 0
    while at < seconds:
        chord = chords[bar % len(chords)]
        for j, n in enumerate(chord):
            t.put(tone(note(n), beat * 4.2, 'soft', .35, .7, .3), at, .10, (j - 1) * .4)
        for b in (0, 1.5, 2.5):
            t.put(tone(note(chord[0]) / 2, beat * .9, 'triangle', .01, .2), at + b * beat, .30)
        for step in range(8):
            if rnd.random() < .6:
                t.put(tone(note(rnd.choice(chord)) * 2, beat * .7, 'sine', .005, .3), at + step * beat / 2, .10, rnd.uniform(-.6, .6))
        if drums and bar >= 2:
            for b in range(4):
                t.put(hit('kick' if b % 2 == 0 else 'snare'), at + b * beat, .45 if b % 2 == 0 else .18)
                t.put(hit('hat'), at + (b + .5) * beat, .12, .3)
        at += beat * 4
        bar += 1
    t.echo(beat * .75, .25)
    n = min(int(1.5 * RATE), len(t.data) // 2)
    t.data[-n:] *= np.linspace(1, 0, n)[:, None]
    t.save(path)
