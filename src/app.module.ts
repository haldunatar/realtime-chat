import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RealtimeController } from './realtime/realtime.controller';
import { RealtimeService } from './realtime/realtime.service';
import { RoomsController } from './rooms/rooms.controller';
import { RoomsService } from './rooms/rooms.service';
import { TranslationService } from './translation/translation.service';

@Module({
  imports: [],
  controllers: [AppController, RealtimeController, RoomsController],
  providers: [AppService, RealtimeService, RoomsService, TranslationService],
})
export class AppModule {}
