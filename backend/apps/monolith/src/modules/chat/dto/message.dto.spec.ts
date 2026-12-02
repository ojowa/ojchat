import { validate } from 'class-validator';
import { MessageDto } from './message.dto';

describe('MessageDto', () => {
  it.each(['call', 'video_call', 'voice_call', 'missed_call'])(
    'accepts %s call-log messages',
    async (type) => {
      const dto = Object.assign(new MessageDto(), {
        content: 'Call - 0:14',
        type,
      });

      await expect(validate(dto)).resolves.toHaveLength(0);
    },
  );

  it('continues rejecting unsupported message types', async () => {
    const dto = Object.assign(new MessageDto(), {
      content: 'Call',
      type: 'invalid_call_type',
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'type')).toBe(true);
  });
});
