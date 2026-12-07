#!/usr/bin/env python3
"""Self-hosted raw-audio ASR (loopback by default). CPU int8 by default; no recordings retained."""
import asyncio
import os
from pathlib import Path
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, HTTPException
import uvicorn

model=None
worker=ThreadPoolExecutor(max_workers=1)
busy=False
@asynccontextmanager
async def lifespan(app):
    global model
    from faster_whisper import WhisperModel
    model=await asyncio.get_running_loop().run_in_executor(worker,lambda:WhisperModel(os.environ.get('KEEPER_ASR_MODEL','small'),device=os.environ.get('KEEPER_ASR_DEVICE','cpu'),compute_type=os.environ.get('KEEPER_ASR_COMPUTE','int8'),cpu_threads=int(os.environ.get('KEEPER_ASR_THREADS','4'))))
    yield
    worker.shutdown(wait=False)
app=FastAPI(lifespan=lifespan)
@app.get('/health')
def health():return {'ready':model is not None}

def recognize(data,suffix):
    with tempfile.TemporaryDirectory(prefix='keeper-speech-') as tmp:
        path=Path(tmp)/('recording'+suffix);path.write_bytes(data)
        # Decode and bound duration before inference, including compressed input.
        import av
        import numpy as np
        frames=[];samples=0
        with av.open(str(path)) as container:
            resampler=av.AudioResampler(format='s16',layout='mono',rate=16000)
            for frame in container.decode(audio=0):
                for part in resampler.resample(frame):
                    samples+=part.samples
                    if samples>16000*91:raise ValueError('Recording exceeds 90 seconds')
                    frames.append(part.to_ndarray().reshape(-1))
            for part in resampler.resample(None):
                samples+=part.samples
                if samples>16000*91:raise ValueError('Recording exceeds 90 seconds')
                frames.append(part.to_ndarray().reshape(-1))
        if not frames:raise ValueError('No audio samples')
        audio=np.concatenate(frames).astype(np.float32)/32768.0
        segments,_=model.transcribe(audio,language=os.environ.get('KEEPER_ASR_LANGUAGE','') or None,beam_size=5,vad_filter=True,condition_on_previous_text=False)
        return {'text':''.join(segment.text for segment in segments).strip()}

@app.post('/transcribe')
async def transcribe(request:Request):
    global busy
    if busy:raise HTTPException(429,'Recognition busy; retry after current recording')
    mime=request.headers.get('content-type','').split(';')[0]
    suffix={'audio/webm':'.webm','audio/ogg':'.ogg','audio/mp4':'.m4a','audio/wav':'.wav'}.get(mime)
    if not suffix:raise HTTPException(415,'Unsupported recording format')
    busy=True
    try:
        data=bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data)>1024*1024:raise HTTPException(413,'Recording exceeds 1 MiB')
        if not data:raise HTTPException(400,'Empty recording')
        try:return await asyncio.get_running_loop().run_in_executor(worker,recognize,bytes(data),suffix)
        except Exception as error:raise HTTPException(422,'Unable to decode/transcribe recording') from error
    finally:busy=False

if __name__=='__main__':uvicorn.run(app,host=os.environ.get('KEEPER_ASR_HOST','127.0.0.1'),port=int(os.environ.get('KEEPER_ASR_PORT','8179')),access_log=False)
