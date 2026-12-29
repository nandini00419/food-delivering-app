pipeline {
    agent any

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Backend Tests') {
            steps {
                dir('server') {
                    sh 'docker run --rm -v "$PWD":/app -w /app node:22-bookworm-slim sh -c "npm ci && npm test"'
                }
            }
        }

        stage('Build and Deploy') {
            steps {
                withCredentials([string(credentialsId: 'GROQ_API_KEY', variable: 'GROQ_API_KEY')]) {
                    sh '''
                        set -eu
                        if [ -e .env ]; then
                            echo "Refusing to overwrite an existing .env in the Jenkins workspace." >&2
                            exit 1
                        fi
                        umask 077
                        printf 'GROQ_API_KEY=%s\nDB_PATH=./storage/twiggy.db\n' "$GROQ_API_KEY" > .env
                        trap 'rm -f .env' EXIT

                        docker compose config --quiet
                        docker compose up --build -d

                        attempt=0
                        until curl -fsS http://127.0.0.1:3001/api/health >/dev/null; do
                            attempt=$((attempt + 1))
                            if [ "$attempt" -ge 30 ]; then
                                echo "App health check failed after 60 seconds." >&2
                                exit 1
                            fi
                            sleep 2
                        done
                    '''
                }
            }
        }
    }

    post {
        success {
            echo 'Deployment complete! App is available at http://localhost:3001'
        }
        failure {
            echo 'Build failed. Showing the last 50 lines of container logs:'
            sh 'docker compose logs --tail=50 || true'
        }
    }
}
