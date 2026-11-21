import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { isSupportedLanguage } from '../common/language';
import {
  RealtimeService,
  type RealtimeSessionPayload,
} from './realtime.service';

interface CreateSessionBody {
  language?: string;
}

@Controller('realtime')
export class RealtimeController {
  constructor(private readonly realtimeService: RealtimeService) {}

  @Post('session')
  createSession(
    @Body() body: CreateSessionBody,
  ): Promise<RealtimeSessionPayload> {
    const language = body.language?.trim().toLowerCase() ?? '';
    if (!isSupportedLanguage(language)) {
      throw new BadRequestException('Language must be dutch or turkish');
    }

    return this.realtimeService.createSession(language);
  }
}
