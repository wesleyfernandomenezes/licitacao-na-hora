FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN chmod +x scripts/start-render.sh
ENV BETA_MODE=1 HOST=0.0.0.0 PORT=10000
EXPOSE 10000
CMD ["sh", "scripts/start-render.sh"]
