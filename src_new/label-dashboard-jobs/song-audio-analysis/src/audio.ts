import { MPEGDecoder } from 'mpg123-decoder';

export interface MonoAudio {
  samples: Float32Array;
  sampleRate: number;
}

/** Reads the channel mode of the first MP3 frame, after any ID3 tag. The decoder returns mono as two channels. */
function isMonoMp3(mp3: Uint8Array): boolean {
  let start = 0;
  if (mp3[0] === 0x49 && mp3[1] === 0x44 && mp3[2] === 0x33) { // "ID3"
    start = 10 + ((mp3[6] << 21) | (mp3[7] << 14) | (mp3[8] << 7) | mp3[9]);
  }
  while (start < mp3.length - 4 && !(mp3[start] === 0xff && (mp3[start + 1] & 0xe0) === 0xe0)) start++;
  return mp3[start + 3] >> 6 === 3;
}

export async function decodeMp3ToMono(mp3: Uint8Array): Promise<MonoAudio> {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const { channelData, samplesDecoded, sampleRate } = decoder.decode(mp3);
    if (!samplesDecoded) throw new Error('No audio could be decoded from the MP3');
    if (channelData.length === 1 || isMonoMp3(mp3)) return { samples: channelData[0], sampleRate };
    const [left, right] = channelData;
    // The same mix as ffmpeg's "-ac 1", which the API uses. A plain average would be 3 dB quieter.
    const samples = new Float32Array(samplesDecoded);
    for (let i = 0; i < samplesDecoded; i++) samples[i] = (left[i] + right[i]) * Math.SQRT1_2;
    return { samples, sampleRate };
  } finally {
    decoder.free();
  }
}

/** The first `maxSeconds` of the audio at `targetRate`, using a windowed-sinc filter. */
export function resample({ samples, sampleRate }: MonoAudio, targetRate: number, maxSeconds: number): Float32Array {
  const input = samples.subarray(0, Math.ceil(maxSeconds * sampleRate));
  if (sampleRate === targetRate) return input;

  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const divisor = gcd(sampleRate, targetRate);
  const phases = targetRate / divisor;
  const step = sampleRate / divisor;
  const cutoff = Math.min(1, targetRate / sampleRate) * 0.97;
  const half = Math.ceil(24 / cutoff);

  // One filter for each possible position between two input samples
  const filters = Array.from({ length: phases }, (_, phase) => {
    const filter = new Float32Array(half * 2);
    let sum = 0;
    for (let i = 0; i < filter.length; i++) {
      const x = i - half + 1 - phase / phases;
      const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
      const window = 0.42 + 0.5 * Math.cos((Math.PI * x) / half) + 0.08 * Math.cos((2 * Math.PI * x) / half);
      filter[i] = sinc * window;
      sum += filter[i];
    }
    return filter.map(value => value / sum);
  });

  const output = new Float32Array(Math.floor((input.length * phases) / step));
  for (let n = 0; n < output.length; n++) {
    const position = n * step;
    const filter = filters[position % phases];
    const start = Math.floor(position / phases) - half + 1;
    let value = 0;
    for (let i = Math.max(0, -start); i < filter.length && start + i < input.length; i++) {
      value += input[start + i] * filter[i];
    }
    output[n] = value;
  }
  return output;
}
