# Song Audio Analysis Lambda (Mood)

Scores the mood of songs (happy, sad, aggressive, relaxed, party) once a day. The API works out tempo, key and the rest right after an upload, but its server doesn't have enough memory for mood.

1. A daily schedule starts this function.
2. It asks the API for songs that have an MP3 but no mood yet, newest first (`GET /api/system/songs-without-mood`).
3. It analyses the first minute of each MP3 and posts the scores to `POST /api/system/song-mood`.
4. The API saves them on the song and generates its AI summary again.

It stops shortly before its time limit, and the next run continues. Songs from before the job existed are included. Replacing a song's audio clears its mood, so it is scored again.

A song that can't be analysed is logged, and tried again the next day. If S3 or the API can't be reached, the run fails and AWS tries again twice.

## Environment variables

| Variable | Description |
|---|---|
| `API_BASE_URL` | Base URL of the API, without `/api` |
| `API_USERNAME` | System user email (same as the other jobs) |
| `API_PASSWORD` | System user password |
| `S3_BUCKET_MASTERS` | The masters bucket (same as the API's) |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Optional. Keys that can read the masters bucket (same as the API's). Without them, the function's role needs access |

## First-time setup

Create the function **before** deploying the jobs with `deploy.sh`, which only updates functions that already exist.

Replace `ACCOUNT_ID`, `MASTERS_BUCKET` and the region (`ap-southeast-1`), which must be the bucket's.

### 1. Deploy the API

It needs the two endpoints above. If `SYSTEM_API_ALLOWED_IPS` is set, the function's requests must come from one of those addresses.

### 2. Create the role

```bash
aws iam create-role --role-name lambda-song-audio-analysis-role \
  --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'

aws iam attach-role-policy --role-name lambda-song-audio-analysis-role \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole

aws iam put-role-policy --role-name lambda-song-audio-analysis-role --policy-name read-masters \
  --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:GetObject","Resource":"arn:aws:s3:::MASTERS_BUCKET/*"},{"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::MASTERS_BUCKET"}]}'
```

`s3:ListBucket` lets the function tell a deleted file from missing access. The `read-masters` policy isn't needed if you set `S3_ACCESS_KEY` and `S3_SECRET_KEY`.

### 3. Create the function

```bash
npm ci
npm run package

aws lambda create-function \
  --function-name song-audio-analysis \
  --runtime nodejs22.x \
  --role arn:aws:iam::ACCOUNT_ID:role/lambda-song-audio-analysis-role \
  --handler dist/index.handler \
  --zip-file fileb://song-audio-analysis.zip \
  --memory-size 2048 \
  --timeout 900 \
  --region ap-southeast-1 \
  --environment "Variables={API_BASE_URL=https://api.example.com,API_USERNAME=system@example.com,API_PASSWORD=your-password,S3_BUCKET_MASTERS=MASTERS_BUCKET}"
```

### 4. Test it on one song

```bash
aws lambda invoke --function-name song-audio-analysis --region ap-southeast-1 \
  --cli-binary-format raw-in-base64-out --cli-read-timeout 910 --payload '{"limit":1}' out.json
cat out.json
```

This scores the newest song without a mood and saves the result. `out.json` shows the number of songs without a mood (`found`), and how many were `saved`, `skipped`, `failed` or `left` for the next run. The log in CloudWatch shows each song.

### 5. Run it every day

```bash
# 19:00 UTC is 3:00 AM in Manila
aws events put-rule --name song-audio-analysis-daily --region ap-southeast-1 \
  --schedule-expression "cron(0 19 * * ? *)"

aws lambda add-permission --function-name song-audio-analysis --region ap-southeast-1 \
  --statement-id song-audio-analysis-daily --action lambda:InvokeFunction --principal events.amazonaws.com \
  --source-arn arn:aws:events:ap-southeast-1:ACCOUNT_ID:rule/song-audio-analysis-daily

aws events put-targets --rule song-audio-analysis-daily --region ap-southeast-1 \
  --targets "Id"="1","Arn"="arn:aws:lambda:ap-southeast-1:ACCOUNT_ID:function:song-audio-analysis"
```

Keep `AUDIO_MOOD_ANALYSIS=off` in the API's `.env`, so that the API leaves mood to this job.

## Development

```bash
npm run test:local -- song.mp3   # score a local file, without S3 or the API
npm run test:local -- --run 1    # run the job for the newest song without a mood and save the result (needs .env)
npm run test:local -- --run      # the same for all of them, without a time limit
```

`npm run package` downloads the mood models (about 16 MB) from essentia.upf.edu the first time and keeps them in `model-cache/`.
