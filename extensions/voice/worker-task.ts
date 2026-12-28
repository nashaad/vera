// The task line the extension writes before the WAV bytes on the transcribe worker's stdin.
export interface TranscribeWorkerTask {
    readonly storage: string;
    readonly model_id: string;
    readonly keyterms?: readonly string[];
    readonly threads?: number;
}
