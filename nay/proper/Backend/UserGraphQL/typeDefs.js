const { gql } = require("apollo-server-express");

const typeDefs = gql`

  type User {
    id: ID!
    name: String
    username: String
    email: String
    phone: String
    password: String
    createTime: String
    token: String
    profileImage: String
    bio: String
    isOnline: Boolean
    lastActive: String
    followers: [User]
    following: [User]
    blocked: [User]
    posts: [Post]
    videos: [Video]
    isPrivate: Boolean
    isRequested: Boolean
  }

  type Notification {
    id: ID!
    recipient: User
    sender: User
    type: String # 'follow', 'follow_request', 'follow_accepted', 'follow_declined', 'comment', 'like', 'comment_like', 'reply', 'reply_like'
    message: String
    post: Post
    commentText: String
    commentId: ID
    isRead: Boolean
    createdAt: String
    requestId: ID
  }

  type FollowRequest {
    id: ID!
    requester: User!
    recipient: User!
    status: String! # 'pending', 'accepted', 'declined'
    createdAt: String!
  }

  type OtpResponse {
    email: String!
    otp: Int!
    otpExpiryTime: String!
  }

  type Post {
    id: ID!
    caption: String
    imageUrl: String
    videoUrl: String
    thumbnailUrl: String
    isVideo: Boolean
    createdBy: User
    createdAt: String
    likes: [Like]
    comments: [Comment]
  }

  type Like {
    user: User
    likedAt: String
  }

  type Comment {
    id: ID!
    text: String
    user: User
    commentedAt: String
    likes: [Like]
    replies: [Reply]
  }

  type Reply {
    id: ID!
    text: String
    user: User
    repliedAt: String
    likes: [Like]
  }

  type Query {
    users: [User]
    getMe: User
    getAllPosts(userId : ID): [Post]
    searchUsers(username: String!): [User]
    suggestedUsers(userId: ID!): [User]
    getUserNotifications(userId: ID!): [Notification]
    getUnreadNotificationsCount(userId: ID!): Int
    getCommentDetails(postId: ID!, commentId: ID!): Comment
    getFollowRequests(userId: ID!): [FollowRequest]
    getUserInformation(id: ID!): User
  }

  type Mutation {
    requestOtp(
      name: String!
      username: String!
      email: String!
      password: String!
      phone: String!
    ): OtpResponse

    registerUser(email: String!, otp: Int!): User

    login(email: String!, password: String!): User

    logout: String

    changePassword(
      email: String!
      oldPassword: String!
      newPassword: String!
    ): String

    createPost(id: ID, caption: String!, image: Upload, video: Upload, thumbnail: Upload): Post
    DeletePost(id: ID!) : String!
    LikePost(userId: ID!,postId: ID!) : String!
    CommentPost(userId: ID!,postId: ID!, text:String!):[Comment]!

    editProfile(
      id: ID
      name: String
      username: String
      caption: String
      image: Upload
    ): User

    followAndUnfollow(id: ID!): User
    blockUser(targetId: ID!): String
    unblockUser(targetId: ID!): String
    markNotificationsAsRead(userId: ID!): String

    # Comment and Reply mutations
    LikeComment(userId: ID!, postId: ID!, commentId: ID!): String
    ReplyToComment(userId: ID!, postId: ID!, commentId: ID!, text: String!): Reply
    DeleteComment(userId: ID!, postId: ID!, commentId: ID!): String
    DeleteReply(userId: ID!, postId: ID!, commentId: ID!, replyId: ID!): Comment
    LikeReply(userId: ID!, postId: ID!, commentId: ID!, replyId: ID!): String

    # Follow Request Mutations
    acceptFollowRequest(requestId: ID!): String
    declineFollowRequest(requestId: ID!): String
  }
`;

module.exports = typeDefs;

