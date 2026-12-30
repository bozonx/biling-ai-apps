import { Module } from "@nestjs/common";
import { GatewayService } from "./gateway.service.js";
import { GatewayController } from "./gateway.controller.js";

export { GatewayService } from "./gateway.service.js";
export { GatewayController } from "./gateway.controller.js";

@Module({ providers: [GatewayService], controllers: [GatewayController] })
export class AppModule {}
