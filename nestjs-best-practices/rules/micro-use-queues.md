---
title: Use Message Queues for Background Jobs
impact: MEDIUM-HIGH
impactDescription: Queues enable reliable background processing
tags: microservices, queues, bullmq, background-jobs
---

## Use Message Queues for Background Jobs

Use `@nestjs/bullmq` for background job processing. Queues decouple long-running tasks from HTTP requests, enable retry logic, and distribute workload across workers. Use them for emails, file processing, notifications, and any task that shouldn't block user requests.

**Incorrect (long-running tasks in HTTP handlers):**

```typescript
// Long-running tasks in HTTP handlers
@Controller('reports')
export class ReportsController {
  @Post()
  async generate(@Body() dto: GenerateReportDto): Promise<Report> {
    // This blocks the request for potentially minutes
    const data = await this.fetchLargeDataset(dto);
    const report = await this.processData(data); // Slow!
    await this.sendEmail(dto.email, report); // Can fail!
    return report; // Client times out
  }
}

// Send inside the request, with no retry
@Injectable()
export class EmailService {
  async sendWelcome(email: string): Promise<void> {
    // If this fails, email is never sent; a crash before it loses the email
    await this.mailer.send({ to: email, template: 'welcome' });
    // No retry, no tracking, no visibility
  }
}

// Use setInterval for scheduled tasks
setInterval(async () => {
  await cleanupOldRecords();
}, 60000); // No error handling, memory leaks
```

**Correct (use BullMQ for background processing):**

```typescript
// Configure BullMQ
import { BullModule } from '@nestjs/bullmq';

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: 'localhost',
        port: 6379,
      },
      defaultJobOptions: {
        removeOnComplete: 1000,
        removeOnFail: 5000,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    }),
    BullModule.registerQueue(
      { name: 'email' },
      { name: 'reports' },
      { name: 'notifications' },
    ),
  ],
})
export class QueueModule {}

// Producer: Add jobs to queue
@Injectable()
export class ReportsService {
  constructor(
    @InjectQueue('reports') private reportsQueue: Queue,
  ) {}

  async requestReport(dto: GenerateReportDto): Promise<{ jobId: string }> {
    // Return immediately, process in background
    const job = await this.reportsQueue.add('generate', dto, {
      priority: dto.urgent ? 1 : 10,
      delay: dto.scheduledFor ? Date.parse(dto.scheduledFor) - Date.now() : 0,
    });

    return { jobId: job.id };
  }

  async getJobStatus(jobId: string): Promise<JobStatus> {
    const job = await this.reportsQueue.getJob(jobId);
    return {
      status: await job.getState(),
      progress: job.progress,
      result: job.returnvalue,
    };
  }
}

// Consumer: a BullMQ consumer extends WorkerHost and implements process().
// BullMQ has no @Process('name'): switch on job.name instead.
@Processor('reports')
export class ReportsProcessor extends WorkerHost {
  private readonly logger = new Logger(ReportsProcessor.name);

  async process(job: Job<GenerateReportDto, Report, string>): Promise<Report> {
    switch (job.name) {
      case 'generate': {
        const data = await this.fetchData(job.data);
        await job.updateProgress(50);

        const report = await this.processData(data);
        await job.updateProgress(90);

        await this.saveReport(report); // safe to repeat: the job can run twice
        await job.updateProgress(100);
        return report;
      }
      default:
        throw new Error(`Unknown job ${job.name}`);
    }
  }

  // Worker events use @OnWorkerEvent(event), inside the consumer class
  @OnWorkerEvent('active')
  onActive(job: Job) {
    this.logger.log(`Processing job ${job.id} of type ${job.name}`);
  }
}

// Email: sent after the data commits, once, with one layer of retries.
// 1. The request records the email in the same transaction as the data (an outbox row).
//    queue.add() runs on the queue's own connection, so calling it next to the save is a dual write.
// 2. After commit, the relay adds the job. The outbox message id is the job id:
//    a job with an id that already exists is not added, so a republished message is ignored.
await this.emailQueue.add(
  'send',
  { to: user.email, template: 'welcome', data: { name: user.name } },
  { jobId: message.id, attempts: 5, backoff: { type: 'exponential', delay: 5000 } },
);

@Processor('email')
export class EmailProcessor extends WorkerHost {
  async process(job: Job<SendEmailDto>): Promise<void> {
    const { to, template, data } = job.data;

    try {
      await this.mailer.send({
        to,
        template,
        context: data,
        idempotencyKey: job.id, // the same key on every attempt, so the provider can drop a duplicate
        retry: false,           // the queue retries; the mailer does not retry underneath
      });
    } catch (error) {
      // Transient (a timeout, a 429, a 4xx SMTP reply such as greylisting): rethrow, the queue retries.
      // Permanent (a refused address): retrying cannot succeed. Record it as failed for good,
      // with an alert, and do not use up the remaining attempts.
      if (this.isPermanent(error)) {
        await this.failedEmails.record(job.id, to, error);
        return;
      }
      throw error;
    }
  }
}

// Scheduled jobs: one run across all instances.
// BullMQ no longer takes a `repeat` option in Queue.add(). Create a job scheduler with
// Queue#upsertJobScheduler() (see Job Schedulers in the BullMQ documentation).
// A plain @Cron() runs on every instance: see rel-one-instance-jobs.
@Processor('maintenance')
export class MaintenanceProcessor extends WorkerHost {
  async process(job: Job): Promise<void> {
    switch (job.name) {
      case 'cleanup':
        await this.cleanupOldReports();
        await this.cleanupExpiredSessions();
        return;
      case 'digest': {
        const users = await this.getUsersForDigest();
        for (const user of users) {
          // One job per user and period: a re-run of this job adds nothing twice
          await this.emailQueue.add(
            'send',
            { to: user.email, template: 'digest' },
            { jobId: `digest:${user.id}:${job.data.period}` },
          );
        }
        return;
      }
    }
  }
}

// Queue monitoring with Bull Board
import { BullBoardModule } from '@bull-board/nestjs';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';

@Module({
  imports: [
    BullBoardModule.forRoot({
      route: '/admin/queues',
      adapter: ExpressAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'email',
      adapter: BullMQAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'reports',
      adapter: BullMQAdapter,
    }),
  ],
})
export class AdminModule {}
```

Rules for jobs:
- **A job runs at least once.** A worker that dies after the work and before the acknowledgement runs it again. Make the handler safe to repeat ([rel-idempotent-consumers](rel-idempotent-consumers.md)).
- **Enqueue after commit, through the outbox**, when the job belongs to a data change ([rel-transactional-outbox](rel-transactional-outbox.md)). A queue on Redis, or on its own database pool, cannot join your transaction.
- **Email:** send after commit; pass an idempotency key that is the same on every attempt; retry at one layer ([rel-retry-one-layer](rel-retry-one-layer.md)); treat a permanent error as final and a transient one as retryable. Configure SPF, DKIM and DMARC for the sending domain, and never send through a file or log transport in production.
- **Know it ran:** a queue fails quietly. Measure how long jobs wait apart from how long they run, record attempts and failure reasons, and alert when a named job goes silent ([obs-traces-metrics-alerts](obs-traces-metrics-alerts.md)).
- **Heavy or blocking handlers** can run in a separate process, so they do not stall the worker.

Reference: [NestJS Queues](https://docs.nestjs.com/application/queues), [NestJS Mail](https://docs.nestjs.com/application/mail), [rel-durable-background-work](rel-durable-background-work.md)
