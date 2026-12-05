ALTER TABLE `User` MODIFY `role` ENUM('benfek', 'principal', 'pharmacy', 'researcher', 'wholesaler', 'admin') NOT NULL DEFAULT 'benfek';
ALTER TABLE `WhatsAppDelivery` ADD COLUMN `playedAt` DATETIME(3) NULL;

CREATE TABLE `WhatsAppConversation` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `businessPhoneId` VARCHAR(191) NOT NULL,
    `waId` VARCHAR(191) NOT NULL,
    `customerName` VARCHAR(191) NULL,
    `userId` INTEGER NULL,
    `assignedToId` INTEGER NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'open',
    `lastInboundAt` DATETIME(3) NULL,
    `lastMessageAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastReadMessageId` INTEGER NOT NULL DEFAULT 0,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `WhatsAppConversation_status_lastMessageAt_id_idx`(`status`, `lastMessageAt`, `id`),
    INDEX `WhatsAppConversation_userId_idx`(`userId`),
    UNIQUE INDEX `WhatsAppConversation_businessPhoneId_waId_key`(`businessPhoneId`, `waId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WhatsAppMessage` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `conversationId` INTEGER NOT NULL,
    `providerMessageId` VARCHAR(191) NULL,
    `requestId` VARCHAR(64) NULL,
    `requestHash` VARCHAR(64) NULL,
    `direction` VARCHAR(16) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `text` TEXT NULL,
    `payload` JSON NOT NULL,
    `replyToProviderId` VARCHAR(191) NULL,
    `source` VARCHAR(32) NOT NULL DEFAULT 'admin',
    `senderId` INTEGER NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'queued',
    `error` TEXT NULL,
    `attemptCount` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lockedAt` DATETIME(3) NULL,
    `claimToken` VARCHAR(64) NULL,
    `requestStartedAt` DATETIME(3) NULL,
    `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `WhatsAppMessage_providerMessageId_key`(`providerMessageId`),
    UNIQUE INDEX `WhatsAppMessage_requestId_key`(`requestId`),
    INDEX `WhatsAppMessage_conversationId_id_idx`(`conversationId`, `id`),
    INDEX `WhatsAppMessage_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WhatsAppAttachment` (
    `id` VARCHAR(36) NOT NULL,
    `conversationId` INTEGER NOT NULL,
    `messageId` INTEGER NULL,
    `uploadedById` INTEGER NULL,
    `kind` VARCHAR(32) NOT NULL,
    `filename` VARCHAR(191) NOT NULL,
    `mimeType` VARCHAR(191) NOT NULL,
    `byteSize` INTEGER NULL,
    `sha256` VARCHAR(64) NULL,
    `voice` BOOLEAN NOT NULL DEFAULT false,
    `recording` BOOLEAN NOT NULL DEFAULT false,
    `mediaId` VARCHAR(191) NULL,
    `storageKey` VARCHAR(191) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
    `error` TEXT NULL,
    `attemptCount` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `claimToken` VARCHAR(64) NULL,
    `lockedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `WhatsAppAttachment_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `WhatsAppAttachment_conversationId_idx`(`conversationId`),
    INDEX `WhatsAppAttachment_messageId_idx`(`messageId`),
    INDEX `WhatsAppAttachment_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WhatsAppAudit` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `actorId` INTEGER NULL,
    `conversationId` INTEGER NULL,
    `action` VARCHAR(64) NOT NULL,
    `entityId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `WhatsAppAudit_conversationId_createdAt_idx`(`conversationId`, `createdAt`),
    INDEX `WhatsAppAudit_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `WhatsAppConversation` ADD CONSTRAINT `WhatsAppConversation_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppConversation` ADD CONSTRAINT `WhatsAppConversation_assignedToId_fkey` FOREIGN KEY (`assignedToId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppMessage` ADD CONSTRAINT `WhatsAppMessage_conversationId_fkey` FOREIGN KEY (`conversationId`) REFERENCES `WhatsAppConversation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `WhatsAppMessage` ADD CONSTRAINT `WhatsAppMessage_senderId_fkey` FOREIGN KEY (`senderId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppAttachment` ADD CONSTRAINT `WhatsAppAttachment_conversationId_fkey` FOREIGN KEY (`conversationId`) REFERENCES `WhatsAppConversation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `WhatsAppAttachment` ADD CONSTRAINT `WhatsAppAttachment_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `WhatsAppMessage`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppAttachment` ADD CONSTRAINT `WhatsAppAttachment_uploadedById_fkey` FOREIGN KEY (`uploadedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppAudit` ADD CONSTRAINT `WhatsAppAudit_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `WhatsAppAudit` ADD CONSTRAINT `WhatsAppAudit_conversationId_fkey` FOREIGN KEY (`conversationId`) REFERENCES `WhatsAppConversation`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
