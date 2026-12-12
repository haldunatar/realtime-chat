import {
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { SupportedLanguage } from '../common/language';

interface TranslateSpeechInput {
  roomId: string;
  participantId: string;
  sourceLanguage: SupportedLanguage;
  targetLanguage: SupportedLanguage;
  pcm16AudioBuffer: Buffer;
}

interface TranslationResult {
  audioBase64: string;
  transcript: string | null;
  format: 'wav';
}

interface OpenAITranscriptionResponse {
  text?: string;
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      audio?: {
        data?: string;
        transcript?: string;
      };
    };
  }>;
}

@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);
  private readonly configuredModel = process.env.OPENAI_TRANSLATION_MODEL;
  private readonly defaultModel = 'gpt-audio-1.5';
  private readonly fallbackModel = 'gpt-4o-audio-preview';
  private readonly voice = process.env.OPENAI_TRANSLATION_VOICE ?? 'alloy';
  private readonly inputSampleRate = 24000;
  private readonly debugTranslation =
    process.env.DEBUG_TRANSLATION === 'true';

  async translateSpeech(input: TranslateSpeechInput): Promise<TranslationResult> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new UnauthorizedException('OPENAI_API_KEY is not configured');
    }

    if (input.pcm16AudioBuffer.length === 0) {
      throw new InternalServerErrorException(
        'Cannot translate an empty audio payload',
      );
    }

    const wavBuffer = this.pcm16ToWavBuffer(input.pcm16AudioBuffer);
    const sourceTranscript = this.debugTranslation
      ? await this.transcribeSourceAudio(input, wavBuffer, apiKey)
      : null;
    const wavBase64 = wavBuffer.toString('base64');
    const candidateModels = [
      this.configuredModel,
      this.defaultModel,
      this.fallbackModel,
    ].filter(
      (model, index, array): model is string =>
        Boolean(model) && array.indexOf(model) === index,
    );

    let lastErrorMessage = 'Unknown OpenAI translation error';

    for (const model of candidateModels) {
      if (this.debugTranslation) {
        this.logger.log(
          JSON.stringify({
            event: 'translation.request',
            roomId: input.roomId,
            participantId: input.participantId,
            model,
            voice: this.voice,
            sourceLanguage: input.sourceLanguage,
            targetLanguage: input.targetLanguage,
            inputFormat: 'wav',
            inputAudioBytes: wavBuffer.length,
          }),
        );
      }

      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          modalities: ['text', 'audio'],
          audio: {
            voice: this.voice,
            format: 'wav',
          },
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `Translate spoken ${input.sourceLanguage} to ${input.targetLanguage}. Return only the translated speech in ${input.targetLanguage}.`,
                },
                {
                  type: 'input_audio',
                  input_audio: {
                    data: wavBase64,
                    format: 'wav',
                  },
                },
              ],
            },
          ],
          store: false,
        }),
      });

      if (response.ok) {
        const data = (await response.json()) as OpenAIChatCompletionResponse;
        const firstMessage = data.choices?.[0]?.message;
        const audioPayload = firstMessage?.audio?.data;
        const transcript =
          firstMessage?.audio?.transcript ?? firstMessage?.content ?? null;

        if (!audioPayload) {
          throw new InternalServerErrorException(
            'OpenAI response did not include translated audio',
          );
        }

        if (this.debugTranslation) {
          this.logger.log(
            JSON.stringify({
              event: 'translation.output',
              roomId: input.roomId,
              participantId: input.participantId,
              sourceLanguage: input.sourceLanguage,
              targetLanguage: input.targetLanguage,
              translatedTranscript: transcript,
              outputAudioBytes: Buffer.from(audioPayload, 'base64').length,
            }),
          );
        }

        return {
          audioBase64: audioPayload,
          transcript,
          format: 'wav',
        };
      }

      const errorBody = await response.text();
      lastErrorMessage = `OpenAI translation request failed (${response.status}): ${errorBody}`;
      const isModelAccessError =
        response.status === 404 &&
        (errorBody.includes('model_not_found') ||
          errorBody.includes('does not exist'));

      if (!isModelAccessError) {
        throw new InternalServerErrorException(lastErrorMessage);
      }
    }

    throw new InternalServerErrorException(lastErrorMessage);
  }

  private async transcribeSourceAudio(
    input: TranslateSpeechInput,
    wavBuffer: Buffer,
    apiKey: string,
  ): Promise<string | null> {
    try {
      const formData = new FormData();
      formData.append(
        'file',
        new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' }),
        'speech.wav',
      );
      formData.append('model', 'whisper-1');
      formData.append(
        'language',
        input.sourceLanguage === 'dutch' ? 'nl' : 'tr',
      );

      const response = await fetch(
        'https://api.openai.com/v1/audio/transcriptions',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
          body: formData,
        },
      );

      if (!response.ok) {
        const errorBody = await response.text();
        this.logger.error(
          JSON.stringify({
            event: 'translation.source_transcription_error',
            roomId: input.roomId,
            participantId: input.participantId,
            status: response.status,
            error: errorBody,
          }),
        );
        return null;
      }

      const result =
        (await response.json()) as OpenAITranscriptionResponse;
      const transcript = result.text?.trim() || null;
      this.logger.log(
        JSON.stringify({
          event: 'translation.source_transcription',
          roomId: input.roomId,
          participantId: input.participantId,
          sourceLanguage: input.sourceLanguage,
          spokenTranscript: transcript,
        }),
      );
      return transcript;
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          event: 'translation.source_transcription_error',
          roomId: input.roomId,
          participantId: input.participantId,
          error: error instanceof Error ? error.message : 'Unknown error',
        }),
      );
      return null;
    }
  }

  private pcm16ToWavBuffer(pcm16AudioBuffer: Buffer): Buffer {
    const bitsPerSample = 16;
    const channelCount = 1;
    const byteRate = (this.inputSampleRate * channelCount * bitsPerSample) / 8;
    const blockAlign = (channelCount * bitsPerSample) / 8;
    const dataSize = pcm16AudioBuffer.length;

    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channelCount, 22);
    header.writeUInt32LE(this.inputSampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);

    return Buffer.concat([header, pcm16AudioBuffer]);
  }
}
