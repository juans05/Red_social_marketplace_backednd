import { EventKind, PostCategory } from '@prisma/client';
import { IsISO8601, IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';

export class CommunityDto {
  @IsString() @Length(3, 60) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(200) coverPublicId?: string;
}

export class ListQuery {
  @IsOptional() @IsString() @MaxLength(50) q?: string;
}

export class PostsQuery {
  @IsOptional() @IsIn(Object.values(PostCategory)) category?: PostCategory;
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}

export class PostDto {
  @IsString() @Length(3, 120) title: string;
  @IsString() @Length(1, 5000) body: string;
  @IsOptional() @IsIn(Object.values(PostCategory)) category?: PostCategory;
  @IsOptional() @IsString() @MaxLength(200) imagePublicId?: string;
}

export class CommentDto {
  @IsString() @Length(1, 2000) body: string;
}

export class CourseDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsInt() @Min(1) @Max(9) minLevel?: number;
  @IsOptional() @IsString() @MaxLength(200) coverPublicId?: string;
}

export class LessonDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(5000) body?: string;
  @IsOptional() @IsString() @MaxLength(40) videoId?: string;
}

export class EventDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsIn(Object.values(EventKind)) kind: EventKind;
  @IsISO8601() startsAt: string;
  @IsOptional() @IsInt() @Min(15) @Max(600) durationMinutes?: number;
}
