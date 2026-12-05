import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
  isSupportedLanguage,
} from '../common/language';

export interface RoomParticipant {
  participantId: string;
  language: SupportedLanguage;
}

interface RoomState {
  roomId: string;
  participants: RoomParticipant[];
}

type RoomUpdateListener = (room: RoomView) => void;

export interface RoomView {
  roomId: string;
  participants: RoomParticipant[];
  capacity: number;
  availableLanguages: readonly SupportedLanguage[];
}

export interface RoomJoinResult extends RoomView {
  participantId: string;
  shareUrl: string;
}

@Injectable()
export class RoomsService {
  private readonly rooms = new Map<string, RoomState>();
  private readonly listeners = new Map<string, Set<RoomUpdateListener>>();
  private readonly maxParticipants = 2;
  private readonly minRoomCode = 100;
  private readonly maxRoomCodeExclusive = 1000;
  private readonly maxRoomCount =
    this.maxRoomCodeExclusive - this.minRoomCode;
  private readonly publicUiOrigin =
    process.env.PUBLIC_UI_ORIGIN ?? 'https://realtime-chat-2erc.onrender.com';

  createRoom(languageInput: string): RoomJoinResult {
    const language = this.validateLanguage(languageInput);
    const roomId = this.generateRoomId();
    const participantId = randomUUID().replace(/-/g, '').slice(0, 12);
    const room: RoomState = {
      roomId,
      participants: [{ participantId, language }],
    };

    this.rooms.set(roomId, room);
    this.notifyRoomUpdated(roomId);

    return {
      ...this.toRoomView(room),
      participantId,
      shareUrl: this.buildShareUrl(roomId),
    };
  }

  joinRoom(roomId: string, languageInput: string): RoomJoinResult {
    const room = this.rooms.get(roomId);
    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (room.participants.length >= this.maxParticipants) {
      throw new ConflictException('Room is full');
    }

    const language = this.validateLanguage(languageInput);
    const participantId = randomUUID().replace(/-/g, '').slice(0, 12);
    room.participants.push({ participantId, language });
    this.notifyRoomUpdated(roomId);

    return {
      ...this.toRoomView(room),
      participantId,
      shareUrl: this.buildShareUrl(roomId),
    };
  }

  getRoom(roomId: string): RoomView {
    const room = this.rooms.get(roomId);
    if (!room) {
      throw new NotFoundException('Room not found');
    }

    return this.toRoomView(room);
  }

  isParticipantInRoom(roomId: string, participantId: string): boolean {
    const room = this.rooms.get(roomId);
    if (!room) {
      return false;
    }

    return room.participants.some(
      (participant) => participant.participantId === participantId,
    );
  }

  subscribeRoom(roomId: string, listener: RoomUpdateListener): () => void {
    const room = this.rooms.get(roomId);
    if (!room) {
      throw new NotFoundException('Room not found');
    }

    const roomListeners =
      this.listeners.get(roomId) ?? new Set<RoomUpdateListener>();
    roomListeners.add(listener);
    this.listeners.set(roomId, roomListeners);

    listener(this.toRoomView(room));

    return () => {
      const currentListeners = this.listeners.get(roomId);
      if (!currentListeners) {
        return;
      }

      currentListeners.delete(listener);
      if (currentListeners.size === 0) {
        this.listeners.delete(roomId);
      }
    };
  }

  private toRoomView(room: RoomState): RoomView {
    return {
      roomId: room.roomId,
      participants: [...room.participants],
      capacity: this.maxParticipants,
      availableLanguages: SUPPORTED_LANGUAGES,
    };
  }

  private buildShareUrl(roomId: string): string {
    return `${this.publicUiOrigin}?room=${encodeURIComponent(roomId)}`;
  }

  private validateLanguage(languageInput: string): SupportedLanguage {
    const normalized = languageInput?.trim().toLowerCase();
    if (!normalized || !isSupportedLanguage(normalized)) {
      throw new BadRequestException('Language must be dutch or turkish');
    }

    return normalized;
  }

  private generateRoomId(): string {
    if (this.rooms.size >= this.maxRoomCount) {
      throw new ConflictException('No room codes available. Please try again.');
    }

    for (let attempt = 0; attempt < this.maxRoomCount; attempt += 1) {
      const candidate = String(
        randomInt(this.minRoomCode, this.maxRoomCodeExclusive),
      );
      if (!this.rooms.has(candidate)) {
        return candidate;
      }
    }

    throw new ConflictException('No room codes available. Please try again.');
  }

  private notifyRoomUpdated(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) {
      return;
    }

    const roomListeners = this.listeners.get(roomId);
    if (!roomListeners?.size) {
      return;
    }

    const roomView = this.toRoomView(room);
    roomListeners.forEach((listener) => {
      listener(roomView);
    });
  }
}
