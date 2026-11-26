import json
import sys

if __name__ == '__main__':
    print(json.dumps({'argv': sys.argv, 'paths': sys.path}))
