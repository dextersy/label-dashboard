# Song Audio Analysis Lambda

Analyses new song masters (tempo, key, energy, danceability, loudness, mood) outside the API server, which doesn't have enough memory for it.

1. The API uploads a master's MP3 to the masters bucket (`<brand>/<release>/MP3/<file>.mp3`).
2. S3 starts this function.
3. It downloads and analyses the MP3, then posts the results to `POST /api/system/song-audio-analysis`.
4. The API saves them on the song and generates its AI summary.

If something fails, AWS tries again twice. Files that no song uses (replaced or deleted) are skipped.

## Environment variables

| Variable | Description |
|---|---|
| `API_BASE_URL` | Base URL of the API, without `/api` |
| `API_USERNAME` | System user email (same as the other jobs) |
| `API_PASSWORD` | System user password |

## First-time setup

Do this **before** deploying the jobs with `deploy.sh`, which only updates functions that already exist.

Replace `ACCOUNT_ID`, `MASTERS_BUCKET` (the API's `S3_BUCKET_MASTERS`) and the region. The function must be in the same region as the bucket. This needs a regular S3 bucket: Lightsail buckets can't start Lambda functions.

### 1. Create the role

```bash
aws iam create-role --role-name lambda-song-audio-analysis-role \
  --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'

aws iam attach-role-policy --role-name lambda-song-audio-analysis-role \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole

aws iam put-role-policy --role-name lambda-song-audio-analysis-role --policy-name read-masters \
  --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:GetObject","Resource":"arn:aws:s3:::MASTERS_BUCKET/*"},{"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::MASTERS_BUCKET"}]}'
```

`s3:ListBucket` lets the function tell a deleted file from missing access.

### 2. Create the function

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
  --timeout 300 \
  --region ap-southeast-1 \
  --environment "Variables={API_BASE_URL=https://api.example.com,API_USERNAME=system@example.com,API_PASSWORD=your-password}"

# At most two songs at a time, because the API limits logins per IP address
aws lambda put-function-concurrency --function-name song-audio-analysis --reserved-concurrent-executions 2
```

New AWS accounts may refuse the last command because their total limit is too low. The function works without it, but many uploads at once can then run into the login limit.

### 3. Deploy the API

It needs the `/api/system/song-audio-analysis` endpoint. If `SYSTEM_API_ALLOWED_IPS` is set, the function's requests must come from one of those addresses.

### 4. Test it on an existing song

```bash
aws lambda invoke --function-name song-audio-analysis --cli-binary-format raw-in-base64-out --cli-read-timeout 310 \
  --payload '{"bucket":"MASTERS_BUCKET","key":"<the song'"'"'s audio_file_mp3>"}' out.json
```

This saves the results on the song. The function's log shows what it did.

### 5. Start it for every new master

In the AWS console, open the function, choose **Add trigger** → **S3**, and select the masters bucket, **All object create events** and the suffix `.mp3`. Unlike `aws s3api put-bucket-notification-configuration`, this keeps the bucket's other notifications.

### 6. Turn off analysis in the API

Set `AUDIO_ANALYSIS=lambda` in the API's `.env` and restart it. To go back, set it to `local` and remove the trigger.

## Development

```bash
npm run test:local -- song.mp3                # analyse a local file, without S3 or the API
npm run test:local -- MASTERS_BUCKET "<key>"  # run the whole job and save the results (needs .env)
```

`npm run package` downloads the mood models (about 16 MB) from essentia.upf.edu the first time and keeps them in `model-cache/`.
