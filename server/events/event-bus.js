import { EventEmitter } from "node:events";

export class EventBus extends EventEmitter {
  publish(channel, payload) {
    this.emit(channel, payload);
  }
}

