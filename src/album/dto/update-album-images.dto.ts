// src/album/dto/update-album-images.dto.ts
import { ArrayNotEmpty, ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateAlbumImagesDto {
  @ApiProperty({
    description:
      '图片 ID 数组。可归档自己的已过审图片，或自己的待审图片（待审图片会让图集自动进入整集评审）；'
      + '不能归档已拒绝的图片，也不能归档别人的待审图片',
    type: [String],
    example: ['550e8400-e29b-41d4-a716-446655440000'],
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  imageIds: string[];
}
