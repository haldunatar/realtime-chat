import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RealtimeController } from './realtime/realtime.controller';
import { RealtimeService } from './realtime/realtime.service';

@Module({
  imports: [],
  controllers: [AppController, RealtimeController],
  providers: [AppService, RealtimeService],
})
export class AppModule {}
