import { IsOptional, IsBoolean, IsString, Matches, ValidateIf } from 'class-validator';

/**
 * Wire format for GET/PUT /v1/notifications/preferences.
 *
 * Must match the NotificationPreference entity columns exactly: the global
 * ValidationPipe runs with `whitelist` + `forbidNonWhitelisted`, so any key
 * not declared here is rejected with a 400 — which is why the previous
 * placeholder fields (enabled/pushEnabled/emailEnabled/categories) made the
 * mobile SettingsScreen/QuietHoursScreen saves fail silently. Unknown keys
 * are still rejected; only the real columns pass through to `Object.assign`
 * in NotificationsService.updatePreferences().
 */
export class NotificationPreferencesDto {
  @IsOptional() @IsBoolean() matchNotify?: boolean;
  @IsOptional() @IsBoolean() messageNotify?: boolean;
  @IsOptional() @IsBoolean() likeNotify?: boolean;
  @IsOptional() @IsBoolean() superLikeNotify?: boolean;
  @IsOptional() @IsBoolean() callNotify?: boolean;
  @IsOptional() @IsBoolean() subscriptionNotify?: boolean;
  @IsOptional() @IsBoolean() marketingNotify?: boolean;

  /**
   * 'HH:MM' (Postgres `time`) or null to disable quiet hours. ValidateIf
   * skips the matcher for null so "clear quiet hours" stays a valid request.
   */
  @ValidateIf((o) => o.quietHoursStart !== undefined && o.quietHoursStart !== null)
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'quietHoursStart must be HH:MM, e.g. 22:00',
  })
  quietHoursStart?: string | null;

  @ValidateIf((o) => o.quietHoursEnd !== undefined && o.quietHoursEnd !== null)
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'quietHoursEnd must be HH:MM, e.g. 08:00',
  })
  quietHoursEnd?: string | null;
}
