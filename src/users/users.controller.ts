import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseInterceptors,
  UploadedFile,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { fileFilter } from '../common/validators/file-upload.validator';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { PageOptionsDto } from '../common/pagination';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AgeGatingGuard } from '../compliance/age-gating.guard';
import { RequireAgeFeature } from '../compliance/age-gating.decorator';
import { AgeRestrictedFeature } from '../compliance/age-gating.policy';

type UploadedFile = {
  originalname: string;
};

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  create(@Body() createUserDto: CreateUserDto) {
    return this.usersService.create(createUserDto);
  }

  @Get()
  findAll(@Query() pageOptionsDto: PageOptionsDto) {
    return this.usersService.findAll(pageOptionsDto);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.usersService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() updateUserDto: UpdateUserDto) {
    return this.usersService.update(id, updateUserDto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.usersService.remove(id);
  }

  // Example: File upload with validation (avatar upload)
  @Post('avatar')
  @UseGuards(JwtAuthGuard, AgeGatingGuard)
  @RequireAgeFeature(AgeRestrictedFeature.USER_GENERATED_CONTENT)
  @UseInterceptors(
    FileInterceptor('file', {
      fileFilter: fileFilter(
        ['.png', '.jpg', '.jpeg'],
        ['image/png', 'image/jpeg'],
      ),
      limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
    }),
  )
  uploadAvatar(@UploadedFile() file: UploadedFile) {
    // Only validation logic shown; file storage logic can be added as needed
    return {
      message: 'Avatar uploaded successfully',
      filename: file.originalname,
    };
  }
}
