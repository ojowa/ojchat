import { validate } from 'class-validator';
import { MessageDto } from './message.dto';

describe('MessageDto', () => {
  it('accepts call-log messages', async () => {
    const dto = Object.assign(new MessageDto(), {
      content: 'Video call - 0:14',
      type: 'call',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('continues rejecting unsupported message types', async () => {
    const dto = Object.assign(new MessageDto(), {
      content: 'Call',
      type: 'video_call',
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'type')).toBe(true);
  });
});
