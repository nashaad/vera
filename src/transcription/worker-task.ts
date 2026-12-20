// The task line the host writes before the WAV bytes on the transcribe worker's stdin.
export interface TranscribeWorkerTask {
    readonly home: string;
    readonly model_id: string;
    readonly keyterms?: readonly string[];
    readonly threads?: number;
}
