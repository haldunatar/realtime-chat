import {
  Body,
  Controller,
  Get,
  MessageEvent,
  Param,
  Post,
  Sse,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import {
  RoomsService,
  type RoomJoinResult,
  type RoomView,
} from './rooms.service';

interface RoomLanguageBody {
  language?: string;
}

@Controller('rooms')
export class RoomsController {
  constructor(private readonly roomsService: RoomsService) {}

  @Post()
  createRoom(@Body() body: RoomLanguageBody): RoomJoinResult {
    return this.roomsService.createRoom(body.language ?? '');
  }

  @Post(':roomId/join')
  joinRoom(
    @Param('roomId') roomId: string,
    @Body() body: RoomLanguageBody,
  ): RoomJoinResult {
    return this.roomsService.joinRoom(roomId, body.language ?? '');
  }

  @Get(':roomId')
  getRoom(@Param('roomId') roomId: string): RoomView {
    return this.roomsService.getRoom(roomId);
  }

  @Sse(':roomId/stream')
  streamRoom(@Param('roomId') roomId: string): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      const unsubscribe = this.roomsService.subscribeRoom(roomId, (room) => {
        subscriber.next({
          type: 'room.updated',
          data: room,
        });
      });

      return () => {
        unsubscribe();
      };
    });
  }
}
