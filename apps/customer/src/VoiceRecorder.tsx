import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Trash2, CheckCircle2, Loader2 } from 'lucide-react';
import { api } from './api';

interface Props {
  onUploaded: (file: { id: string; duration_sec: number } | null) => void;
  existing?: { id: string; duration_sec: number } | null;
}

export default function VoiceRecorder({ onUploaded, existing }: Props) {
  const [recording, setRecording] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<any>(null);
  const startTimeRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      clearInterval(timerRef.current);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const startRecording = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunksRef.current = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const durationSec = Math.max(1, Math.round(((Date.now() - startTimeRef.current) / 1000) * 10) / 10);
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        setPreviewUrl(url);
        setUploading(true);
        try {
          const fd = new FormData();
          fd.append('file', blob, 'voice-note.webm');
          fd.append('duration_sec', String(durationSec));
          const res = await api('/api/customer/upload/voice', { method: 'POST', body: fd });
          onUploaded({ id: res.file.id, duration_sec: durationSec });
        } catch (err: any) {
          setError(err.message || 'Voice upload failed');
        } finally {
          setUploading(false);
        }
      };
      startTimeRef.current = Date.now();
      setSeconds(0);
      mediaRecorderRef.current = mr;
      mr.start();
      setRecording(true);
      timerRef.current = setInterval(() => {
        setSeconds((s) => {
          if (s >= 59) {
            mr.stop();
            setRecording(false);
            clearInterval(timerRef.current);
            return 60;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      setError('Microphone permission denied or unavailable. Please allow microphone access or type your instructions above.');
    }
  };

  const stopRecording = () => {
    clearInterval(timerRef.current);
    mediaRecorderRef.current?.stop();
    setRecording(false);
  };

  const clear = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSeconds(0);
    onUploaded(null);
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-slate-700">Voice Message (Optional)</span>
        {existing && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
            <CheckCircle2 className="w-3 h-3" /> Attached ({existing.duration_sec}s)
          </span>
        )}
      </div>

      {!existing && !recording && !uploading && (
        <button
          type="button"
          onClick={startRecording}
          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-800 text-xs font-semibold hover:border-blue-400 hover:text-blue-700 transition"
        >
          <Mic className="w-4 h-4 text-blue-600" /> Record Voice Message
        </button>
      )}

      {recording && (
        <div className="flex items-center justify-between bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-ping" />
            <span className="text-xs font-bold text-red-700 tabular-nums">
              Recording 0:{String(seconds).padStart(2, '0')}
            </span>
          </div>
          <button
            type="button"
            onClick={stopRecording}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700"
          >
            <Square className="w-3 h-3 fill-current" /> Stop
          </button>
        </div>
      )}

      {uploading && (
        <div className="flex items-center gap-2 text-xs text-slate-600 py-2">
          <Loader2 className="w-4 h-4 animate-spin text-blue-600" /> Uploading voice message securely...
        </div>
      )}

      {existing && previewUrl && (
        <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl p-2">
          <audio controls src={previewUrl} className="h-8 flex-1" />
          <button
            type="button"
            onClick={clear}
            className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && <p className="text-[11px] text-amber-700 mt-2 leading-relaxed">{error}</p>}
    </div>
  );
}
