import { Controller, Post } from '@nestjs/common';
import {
  RealtimeService,
  type RealtimeSessionPayload,
} from './realtime.service';

@Controller('realtime')
export class RealtimeController {
  constructor(private readonly realtimeService: RealtimeService) {}

  @Post('session')
  createSession(): Promise<RealtimeSessionPayload> {
    return this.realtimeService.createSession();
  }
}
