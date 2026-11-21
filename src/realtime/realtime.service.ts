import {
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { type SupportedLanguage } from '../common/language';

interface OpenAIRealtimeSessionResponse {
  value?: string;
  client_secret?: {
    value?: string;
  };
  model?: string;
  expires_at?: number;
}

export interface RealtimeSessionPayload {
  clientSecret: string;
  model: string;
  voice: string;
  expiresAt: number | null;
}

@Injectable()
export class RealtimeService {
  private readonly configuredModel = process.env.OPENAI_REALTIME_MODEL;
  private readonly defaultModel = 'gpt-realtime';
  private readonly fallbackModel = 'gpt-realtime-2.1';
  private readonly realtimeVoice = process.env.OPENAI_REALTIME_VOICE ?? 'alloy';

  async createSession(
    language: SupportedLanguage,
  ): Promise<RealtimeSessionPayload> {
    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      throw new UnauthorizedException('OPENAI_API_KEY is not configured');
    }

    const candidateModels = [
      this.configuredModel,
      this.defaultModel,
      this.fallbackModel,
    ].filter(
      (model, index, array): model is string =>
        Boolean(model) && array.indexOf(model) === index,
    );

    let lastErrorMessage = 'Unknown OpenAI Realtime session error';

    for (const model of candidateModels) {
      const response = await fetch(
        'https://api.openai.com/v1/realtime/client_secrets',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            session: {
              type: 'realtime',
              model,
              instructions: this.getInstructionsForLanguage(language),
            },
          }),
        },
      );

      if (response.ok) {
        const data = (await response.json()) as OpenAIRealtimeSessionResponse;
        const clientSecret = data.value ?? data.client_secret?.value;

        if (!clientSecret) {
          throw new InternalServerErrorException(
            'OpenAI Realtime session is missing client secret',
          );
        }

        return {
          clientSecret,
          model: data.model ?? model,
          voice: this.realtimeVoice,
          expiresAt: data.expires_at ?? null,
        };
      }

      const errorBody = await response.text();
      lastErrorMessage = `Failed to create OpenAI Realtime session (${response.status}): ${errorBody}`;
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

  private getInstructionsForLanguage(language: SupportedLanguage): string {
    return `You are a voice assistant. Always respond in ${language}.`;
  }
}
