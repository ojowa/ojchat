import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Headers,
  UseInterceptors,
  UploadedFile,
  Res,
  NotFoundException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { PresignedUrlDto } from './dto';
import { MediaService } from './media.service';

@ApiTags('Media')
@ApiBearerAuth()
@Controller()
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Post('upload')
  @ApiOperation({ summary: 'Upload file' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo'))
  upload(
    @Headers('x-user-id') userId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() body: any,
  ) {
    return this.mediaService.upload(userId, body, file);
  }

  @Post('presigned-url')
  @ApiOperation({ summary: 'Get presigned URL' })
  presigned(@Headers('x-user-id') userId: string, @Body() body: PresignedUrlDto) {
    return this.mediaService.getPresignedUrl(userId, body);
  }

  @Get('config')
  @ApiOperation({ summary: 'Get storage provider config status' })
  getConfig() {
    return this.mediaService.getStorageConfig();
  }

  @Post('reload')
  @ApiOperation({ summary: 'Reload storage provider (after config change)' })
  reload() {
    return this.mediaService.reloadStorage();
  }

  @Get('files/:key(*)')
  @ApiOperation({ summary: 'Serve local file' })
  serveFile(@Param('key') key: string, @Res() res: Response) {
    const uploadDir = path.join(process.cwd(), 'uploads');
    // Resolve and validate the path stays inside the upload directory to
    // prevent path traversal (e.g. /v1/media/files/../../etc/passwd).
    const filePath = path.resolve(uploadDir, key);
    if (!filePath.startsWith(uploadDir + path.sep) && filePath !== uploadDir) {
      throw new NotFoundException('File not found');
    }
    if (!fs.existsSync(filePath)) {
      throw new NotFoundException('File not found');
    }
    res.sendFile(filePath);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get media' })
  get(@Param('id') id: string) {
    return this.mediaService.getMedia(id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete media' })
  delete(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.mediaService.deleteMedia(id, userId);
  }
}
