import { run } from '../proc';
import type { Hardware } from '../../shared/types';

/** Encoder settings chosen for a visually clean upload. YouTube re-encodes everything anyway. */
const ENCODERS: Record<string, { name: string; gpu: boolean; args: string[] }> = {
  h264_nvenc: { name: 'NVIDIA NVENC', gpu: true, args: ['-preset', 'p6', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-pix_fmt', 'yuv420p'] },
  h264_amf: { name: 'AMD AMF', gpu: true, args: ['-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', '-pix_fmt', 'yuv420p'] },
  h264_qsv: { name: 'Intel Quick Sync', gpu: true, args: ['-preset', 'slow', '-global_quality', '19', '-pix_fmt', 'nv12'] },
  libx264: { name: 'CPU (x264)', gpu: false, args: ['-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p'] },
  libopenh264: { name: 'CPU (OpenH264)', gpu: false, args: ['-b:v', '16M', '-pix_fmt', 'yuv420p'] },
  h264_mf: { name: 'CPU (Windows)', gpu: false, args: ['-hw_encoding', '0', '-b:v', '16M', '-pix_fmt', 'yuv420p'] },
};

/**
 * ffmpeg lists every encoder it was built with, whether or not the card and driver exist,
 * so each one is tried on a short clip.
 */
export async function findEncoders(ffmpeg: string, useGpu: boolean): Promise<string[]> {
  const works = await Promise.all(Object.entries(ENCODERS).map(async ([id, e]) => {
    if (e.gpu && !useGpu) return null;
    const r = await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=0.5', '-c:v', id, ...e.args, '-f', 'null', '-'], { timeoutMs: 30_000 })
      .catch(() => null);
    return r?.code === 0 ? id : null;
  }));
  return works.filter((x): x is string => x !== null);
}

/** Replaces "-c:v auto" with each working encoder in turn, so a busy or broken GPU falls back to the CPU. */
export function withEncoder(args: string[], encoders: string[]): string[][] {
  const i = args.findIndex((a, n) => /^-(c:v|vcodec|codec:v)$/.test(a) && args[n + 1] === 'auto');
  if (i < 0) return [args];
  if (!encoders.length) return [[...args.slice(0, i), ...args.slice(i + 2)]];
  return encoders.map((id) => [...args.slice(0, i), '-c:v', id, ...ENCODERS[id].args, ...args.slice(i + 2)]);
}

/** Asks Blender which graphics devices Cycles can use. */
const GPU_PROBE = `
import bpy
prefs = bpy.context.preferences.addons['cycles'].preferences
found = ''
for kind in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
    except Exception:
        continue
    names = [d.name for d in prefs.devices if d.type == kind]
    if names:
        found = kind + '|' + names[0]
        break
print('HYDROGEN_GPU=' + found)
`;

export async function findHardware(ffmpeg: string, blender: string | null, useGpu: boolean): Promise<Hardware & { encoders: string[] }> {
  const [encoders, probe] = await Promise.all([
    findEncoders(ffmpeg, useGpu),
    blender && useGpu
      ? run(blender, ['--background', '--factory-startup', '--python-expr', GPU_PROBE], { timeoutMs: 120_000 }).catch(() => null)
      : null,
  ]);
  const gpu = /HYDROGEN_GPU=(\w+)\|(.+)/.exec(probe?.stdout ?? '');
  const best = encoders[0];
  return {
    encoders,
    encoder: best ?? '',
    encoderName: best ? ENCODERS[best].name : 'Built-in',
    gpuEncoding: best ? ENCODERS[best].gpu : false,
    renderer: gpu ? `${gpu[2].trim()} (${gpu[1]})` : 'CPU',
    gpuRendering: Boolean(gpu),
  };
}
