import { Global, Module } from "@nestjs/common";
import { VendorOutboxService } from "./vendor-outbox.service.js";

@Global()
@Module({
  providers: [VendorOutboxService],
  exports: [VendorOutboxService],
})
export class VendorOutboxModule { }
